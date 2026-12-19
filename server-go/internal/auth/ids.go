package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
)

var b64url = base64.RawURLEncoding

// RandomToken returns n random bytes as an unpadded base64url string.
func RandomToken(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic("auth: system random source failed: " + err.Error())
	}
	return b64url.EncodeToString(b)
}

// NewID returns a random 128-bit identifier (32 hex characters).
func NewID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic("auth: system random source failed: " + err.Error())
	}
	return hex.EncodeToString(b)
}

// HashToken returns the hex SHA-256 of an opaque token. Refresh tokens are
// stored only in this form, so a leaked database cannot be replayed. A fast
// hash is right here: the input is 256 bits of randomness, not a password.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func fillRandom(b []byte) (int, error) { return rand.Read(b) }
