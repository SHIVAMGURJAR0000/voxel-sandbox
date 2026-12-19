package auth

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

// Audiences. A token is only valid for the audience it was made for, so an
// access token can never be used to join a game server and vice versa.
const (
	AudHub  = "hub"  // access token, sent to the hub API
	AudGame = "game" // join ticket, shown once to a game server
)

// Claims is the payload of every token the hub signs.
type Claims struct {
	Iss  string `json:"iss"`
	Sub  string `json:"sub"` // user ID
	Aud  string `json:"aud"`
	Iat  int64  `json:"iat"`
	Exp  int64  `json:"exp"`
	Jti  string `json:"jti,omitempty"`
	Name string `json:"name,omitempty"` // display name (join tickets)
	Skin string `json:"skin,omitempty"` // skin colour (join tickets)
	Room string `json:"room,omitempty"` // room code (join tickets)
	Srv  string `json:"srv,omitempty"`  // game server the ticket is for (join tickets)
}

var (
	ErrTokenMalformed = errors.New("auth: malformed token")
	ErrTokenSignature = errors.New("auth: bad token signature")
	ErrTokenExpired   = errors.New("auth: token expired")
	ErrTokenNotYet    = errors.New("auth: token not valid yet")
	ErrTokenAudience  = errors.New("auth: wrong token audience")
	ErrTokenIssuer    = errors.New("auth: wrong token issuer")
)

const clockLeeway = 5 * time.Second

// Signer signs tokens with an Ed25519 key. Only the hub holds the private key;
// game servers get the public half from /.well-known/jwks.json and can verify
// tickets without ever being able to forge one.
type Signer struct {
	priv   ed25519.PrivateKey
	pub    ed25519.PublicKey
	kid    string
	issuer string
	header string // pre-encoded JWT header
}

// NewSigner builds a Signer from a 32-byte seed.
func NewSigner(seed []byte, issuer string) (*Signer, error) {
	if len(seed) != ed25519.SeedSize {
		return nil, fmt.Errorf("auth: signing seed must be %d bytes", ed25519.SeedSize)
	}
	priv := ed25519.NewKeyFromSeed(seed)
	pub := priv.Public().(ed25519.PublicKey)
	s := &Signer{priv: priv, pub: pub, kid: keyID(pub), issuer: issuer}
	hdr, _ := json.Marshal(map[string]string{"alg": "EdDSA", "typ": "JWT", "kid": s.kid})
	s.header = b64url.EncodeToString(hdr)
	return s, nil
}

// LoadOrCreateSigner reads the base64 seed in path, or creates a new key there
// (mode 0600) if the file does not exist. An empty path makes an ephemeral key:
// every token becomes invalid when the hub restarts.
func LoadOrCreateSigner(path, issuer string) (s *Signer, created bool, err error) {
	if path == "" {
		seed := make([]byte, ed25519.SeedSize)
		if _, err := rand.Read(seed); err != nil {
			return nil, false, err
		}
		s, err = NewSigner(seed, issuer)
		return s, true, err
	}
	data, err := os.ReadFile(path)
	if err == nil {
		seed, derr := base64.StdEncoding.DecodeString(strings.TrimSpace(string(data)))
		if derr != nil {
			return nil, false, fmt.Errorf("auth: key file %s is not base64: %w", path, derr)
		}
		s, err = NewSigner(seed, issuer)
		return s, false, err
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, false, err
	}
	seed := make([]byte, ed25519.SeedSize)
	if _, err := rand.Read(seed); err != nil {
		return nil, false, err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return nil, false, err
	}
	_, werr := f.WriteString(base64.StdEncoding.EncodeToString(seed) + "\n")
	cerr := f.Close()
	if werr != nil || cerr != nil {
		return nil, false, errors.Join(werr, cerr)
	}
	s, err = NewSigner(seed, issuer)
	return s, true, err
}

func keyID(pub ed25519.PublicKey) string {
	sum := sha256.Sum256(pub)
	return b64url.EncodeToString(sum[:6])
}

// Sign returns a compact JWT. Iss is always set to the signer's issuer.
func (s *Signer) Sign(c Claims) (string, error) {
	c.Iss = s.issuer
	body, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	signing := s.header + "." + b64url.EncodeToString(body)
	sig := ed25519.Sign(s.priv, []byte(signing))
	return signing + "." + b64url.EncodeToString(sig), nil
}

// Verifier returns a verifier that trusts this signer's key.
func (s *Signer) Verifier() *Verifier {
	v := NewVerifier(s.issuer)
	v.AddKey(s.kid, s.pub)
	return v
}

// JWKS is the public key set, in the standard JSON Web Key Set layout.
func (s *Signer) JWKS() map[string]any {
	return map[string]any{"keys": []map[string]string{{
		"kty": "OKP", "crv": "Ed25519", "alg": "EdDSA", "use": "sig",
		"kid": s.kid, "x": b64url.EncodeToString(s.pub),
	}}}
}

// Verifier checks token signatures against a set of public keys.
type Verifier struct {
	issuer string
	keys   map[string]ed25519.PublicKey
}

func NewVerifier(issuer string) *Verifier {
	return &Verifier{issuer: issuer, keys: map[string]ed25519.PublicKey{}}
}

func (v *Verifier) AddKey(kid string, pub ed25519.PublicKey) { v.keys[kid] = pub }

// Verify checks signature, issuer, audience and time window, and returns the
// claims. Only EdDSA is accepted; the header's alg is never used to pick an
// algorithm, so "none" and HMAC-confusion tricks do not apply.
func (v *Verifier) Verify(token, wantAud string, now time.Time) (Claims, error) {
	var zero Claims
	if len(token) > 4096 {
		return zero, ErrTokenMalformed
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return zero, ErrTokenMalformed
	}
	hdrRaw, err := b64url.DecodeString(parts[0])
	if err != nil {
		return zero, ErrTokenMalformed
	}
	var hdr struct {
		Alg string `json:"alg"`
		Kid string `json:"kid"`
	}
	if err := json.Unmarshal(hdrRaw, &hdr); err != nil || hdr.Alg != "EdDSA" {
		return zero, ErrTokenMalformed
	}
	pub, ok := v.keys[hdr.Kid]
	if !ok {
		return zero, ErrTokenSignature
	}
	sig, err := b64url.DecodeString(parts[2])
	if err != nil || len(sig) != ed25519.SignatureSize {
		return zero, ErrTokenMalformed
	}
	if !ed25519.Verify(pub, []byte(parts[0]+"."+parts[1]), sig) {
		return zero, ErrTokenSignature
	}
	body, err := b64url.DecodeString(parts[1])
	if err != nil {
		return zero, ErrTokenMalformed
	}
	var c Claims
	if err := json.Unmarshal(body, &c); err != nil {
		return zero, ErrTokenMalformed
	}
	if c.Iss != v.issuer {
		return zero, ErrTokenIssuer
	}
	if c.Aud != wantAud {
		return zero, ErrTokenAudience
	}
	n := now.Unix()
	if c.Exp == 0 || n >= c.Exp+int64(clockLeeway/time.Second) {
		return zero, ErrTokenExpired
	}
	if c.Iat > n+int64(clockLeeway/time.Second) {
		return zero, ErrTokenNotYet
	}
	return c, nil
}
