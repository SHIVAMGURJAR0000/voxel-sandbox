// Package auth holds the cryptography of the hub: password hashing, signed
// tokens and opaque refresh tokens. It knows nothing about HTTP or storage.
package auth

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/scrypt"
)

// PasswordParams are the argon2id cost settings for newly created hashes.
type PasswordParams struct {
	Memory  uint32 // KiB
	Time    uint32
	Threads uint8
	SaltLen uint32
	KeyLen  uint32
}

// DefaultPasswordParams: 64 MiB, 2 passes, 1 lane. Above the OWASP minimum and
// still about 60-100 ms on a small server.
var DefaultPasswordParams = PasswordParams{Memory: 64 * 1024, Time: 2, Threads: 1, SaltLen: 16, KeyLen: 32}

const (
	prefixArgon2 = "$argon2id$"
	prefixLegacy = "$legacy-scrypt$"
)

var (
	// ErrUnknownHash means the stored secret is not in a format we understand.
	ErrUnknownHash = errors.New("auth: unknown password hash format")

	rawStd = base64.RawStdEncoding
)

// Hasher hashes and verifies passwords. A semaphore bounds how many hashes run
// at once: argon2id is memory-hard, so unlimited concurrency lets a burst of
// logins exhaust RAM.
type Hasher struct {
	params PasswordParams
	sem    chan struct{}
	dummy  string
}

// NewHasher builds a Hasher that runs at most maxConcurrent hashes at a time.
func NewHasher(p PasswordParams, maxConcurrent int) (*Hasher, error) {
	if maxConcurrent < 1 {
		maxConcurrent = 1
	}
	h := &Hasher{params: p, sem: make(chan struct{}, maxConcurrent)}
	d, err := h.Hash(context.Background(), RandomToken(16))
	if err != nil {
		return nil, err
	}
	h.dummy = d
	return h, nil
}

func (h *Hasher) acquire(ctx context.Context) error {
	select {
	case h.sem <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (h *Hasher) release() { <-h.sem }

// Hash returns a PHC-format argon2id string for the password.
func (h *Hasher) Hash(ctx context.Context, password string) (string, error) {
	if err := h.acquire(ctx); err != nil {
		return "", err
	}
	defer h.release()

	salt := make([]byte, h.params.SaltLen)
	if _, err := fillRandom(salt); err != nil {
		return "", err
	}
	key := argon2.IDKey([]byte(password), salt, h.params.Time, h.params.Memory, h.params.Threads, h.params.KeyLen)
	return fmt.Sprintf("%sv=%d$m=%d,t=%d,p=%d$%s$%s",
		prefixArgon2, argon2.Version, h.params.Memory, h.params.Time, h.params.Threads,
		rawStd.EncodeToString(salt), rawStd.EncodeToString(key)), nil
}

// VerifyResult is the outcome of checking a password.
type VerifyResult struct {
	OK bool
	// NeedsRehash is set when the password was right but the stored hash is a
	// legacy format or uses weaker parameters than the current ones.
	NeedsRehash bool
}

// Verify checks a password against a stored secret.
func (h *Hasher) Verify(ctx context.Context, password, encoded string) (VerifyResult, error) {
	switch {
	case strings.HasPrefix(encoded, prefixArgon2):
		return h.verifyArgon2(ctx, password, encoded)
	case strings.HasPrefix(encoded, prefixLegacy):
		return h.verifyLegacy(ctx, password, encoded)
	default:
		return VerifyResult{}, ErrUnknownHash
	}
}

// VerifyDummy spends the same time as a real verification. Call it when the
// username does not exist, so response time does not reveal which names exist.
func (h *Hasher) VerifyDummy(ctx context.Context, password string) {
	_, _ = h.Verify(ctx, password, h.dummy)
}

func (h *Hasher) verifyArgon2(ctx context.Context, password, encoded string) (VerifyResult, error) {
	// $argon2id$v=19$m=65536,t=2,p=1$<salt>$<hash>
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 {
		return VerifyResult{}, ErrUnknownHash
	}
	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return VerifyResult{}, ErrUnknownHash
	}
	var m, t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil {
		return VerifyResult{}, ErrUnknownHash
	}
	if m == 0 || t == 0 || p == 0 || m > 1<<20 || t > 16 { // sanity bounds on stored values
		return VerifyResult{}, ErrUnknownHash
	}
	salt, err := rawStd.DecodeString(parts[4])
	if err != nil || len(salt) == 0 {
		return VerifyResult{}, ErrUnknownHash
	}
	want, err := rawStd.DecodeString(parts[5])
	if err != nil || len(want) == 0 {
		return VerifyResult{}, ErrUnknownHash
	}

	if err := h.acquire(ctx); err != nil {
		return VerifyResult{}, err
	}
	defer h.release()
	got := argon2.IDKey([]byte(password), salt, t, m, p, uint32(len(want)))
	if subtle.ConstantTimeCompare(got, want) != 1 {
		return VerifyResult{}, nil
	}
	weaker := m != h.params.Memory || t != h.params.Time || p != h.params.Threads || uint32(len(want)) != h.params.KeyLen
	return VerifyResult{OK: true, NeedsRehash: weaker}, nil
}

// LegacyScryptSecret wraps a hash from the old Node registry. That code
// derived the key with scrypt(password, saltHexString, 64) - note the salt is
// the hex text itself, not the bytes it encodes - and stored both as hex.
func LegacyScryptSecret(saltHex, hashHex string) (string, error) {
	if saltHex == "" || strings.ContainsAny(saltHex, "$ ") {
		return "", errors.New("auth: bad legacy salt")
	}
	if b, err := hex.DecodeString(hashHex); err != nil || len(b) != 64 {
		return "", errors.New("auth: bad legacy hash")
	}
	return prefixLegacy + saltHex + "$" + strings.ToLower(hashHex), nil
}

func (h *Hasher) verifyLegacy(ctx context.Context, password, encoded string) (VerifyResult, error) {
	parts := strings.Split(encoded, "$")
	if len(parts) != 4 {
		return VerifyResult{}, ErrUnknownHash
	}
	want, err := hex.DecodeString(parts[3])
	if err != nil || len(want) != 64 {
		return VerifyResult{}, ErrUnknownHash
	}
	if err := h.acquire(ctx); err != nil {
		return VerifyResult{}, err
	}
	defer h.release()
	got, err := scrypt.Key([]byte(password), []byte(parts[2]), 1<<14, 8, 1, 64)
	if err != nil {
		return VerifyResult{}, err
	}
	if subtle.ConstantTimeCompare(got, want) != 1 {
		return VerifyResult{}, nil
	}
	return VerifyResult{OK: true, NeedsRehash: true}, nil
}
