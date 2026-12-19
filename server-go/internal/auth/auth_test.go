package auth

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var fastParams = PasswordParams{Memory: 64, Time: 1, Threads: 1, SaltLen: 16, KeyLen: 32}

func newTestHasher(t *testing.T) *Hasher {
	t.Helper()
	h, err := NewHasher(fastParams, 2)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func TestHashAndVerify(t *testing.T) {
	h := newTestHasher(t)
	ctx := context.Background()
	enc, err := h.Hash(ctx, "correct horse")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(enc, "$argon2id$v=19$m=64,t=1,p=1$") {
		t.Fatalf("unexpected PHC string: %s", enc)
	}
	res, err := h.Verify(ctx, "correct horse", enc)
	if err != nil || !res.OK || res.NeedsRehash {
		t.Fatalf("right password: %+v %v", res, err)
	}
	res, err = h.Verify(ctx, "wrong", enc)
	if err != nil || res.OK {
		t.Fatalf("wrong password accepted: %+v %v", res, err)
	}
	enc2, _ := h.Hash(ctx, "correct horse")
	if enc == enc2 {
		t.Fatal("two hashes of the same password must differ (random salt)")
	}
}

func TestVerifyFlagsWeakerParamsForRehash(t *testing.T) {
	old := newTestHasher(t)
	enc, _ := old.Hash(context.Background(), "pw-123456")
	stronger, err := NewHasher(PasswordParams{Memory: 128, Time: 2, Threads: 1, SaltLen: 16, KeyLen: 32}, 1)
	if err != nil {
		t.Fatal(err)
	}
	res, err := stronger.Verify(context.Background(), "pw-123456", enc)
	if err != nil || !res.OK || !res.NeedsRehash {
		t.Fatalf("want OK+NeedsRehash, got %+v %v", res, err)
	}
}

// The vector was produced by the old Node registry's own call:
// crypto.scryptSync('hunter22', '00112233445566778899aabbccddeeff', 64).
func TestLegacyNodeScryptHash(t *testing.T) {
	const salt = "00112233445566778899aabbccddeeff"
	const hash = "bfd3c42e8e6199d66807327db5e0f66f2e8514480dfe347faf5258c841e89077a41a5c3f9d0118670e0d13df1f52879ca6268f67774a05f358aaf6d65bd49d5e"
	secret, err := LegacyScryptSecret(salt, hash)
	if err != nil {
		t.Fatal(err)
	}
	h := newTestHasher(t)
	res, err := h.Verify(context.Background(), "hunter22", secret)
	if err != nil || !res.OK || !res.NeedsRehash {
		t.Fatalf("legacy hash should verify and ask for rehash: %+v %v", res, err)
	}
	res, _ = h.Verify(context.Background(), "hunter23", secret)
	if res.OK {
		t.Fatal("wrong password accepted against legacy hash")
	}
}

func TestVerifyRejectsGarbage(t *testing.T) {
	h := newTestHasher(t)
	for _, enc := range []string{
		"", "plain", "$argon2id$", "$argon2id$v=19$m=64,t=1,p=1$abc",
		"$argon2id$v=19$m=999999999,t=1,p=1$YWJj$YWJj", // absurd memory from a bad row
		"$argon2id$v=18$m=64,t=1,p=1$YWJj$YWJj",
		"$legacy-scrypt$salt$nothex",
	} {
		if _, err := h.Verify(context.Background(), "x", enc); err == nil {
			t.Errorf("expected error for %q", enc)
		}
	}
}

func TestHasherConcurrencyLimitHonoursContext(t *testing.T) {
	h, _ := NewHasher(fastParams, 1)
	h.sem <- struct{}{} // pretend another hash is running
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := h.Hash(ctx, "x"); err == nil {
		t.Fatal("expected the context to cancel a waiting hash")
	}
}

func newSigner(t *testing.T) *Signer {
	t.Helper()
	s, _, err := LoadOrCreateSigner("", "voxelhub")
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestTokenRoundTrip(t *testing.T) {
	s := newSigner(t)
	now := time.Now()
	tok, err := s.Sign(Claims{Sub: "u1", Aud: AudHub, Iat: now.Unix(), Exp: now.Add(time.Minute).Unix(), Name: "bob"})
	if err != nil {
		t.Fatal(err)
	}
	c, err := s.Verifier().Verify(tok, AudHub, now)
	if err != nil || c.Sub != "u1" || c.Name != "bob" || c.Iss != "voxelhub" {
		t.Fatalf("round trip failed: %+v %v", c, err)
	}
}

func TestTokenRejections(t *testing.T) {
	s := newSigner(t)
	other := newSigner(t)
	now := time.Now()
	good := Claims{Sub: "u1", Aud: AudHub, Iat: now.Unix(), Exp: now.Add(time.Minute).Unix()}
	tok, _ := s.Sign(good)
	v := s.Verifier()

	if _, err := v.Verify(tok, AudGame, now); err != ErrTokenAudience {
		t.Errorf("wrong audience: got %v", err)
	}
	if _, err := v.Verify(tok, AudHub, now.Add(time.Hour)); err != ErrTokenExpired {
		t.Errorf("expired: got %v", err)
	}
	future := good
	future.Iat = now.Add(time.Hour).Unix()
	future.Exp = now.Add(2 * time.Hour).Unix()
	ftok, _ := s.Sign(future)
	if _, err := v.Verify(ftok, AudHub, now); err != ErrTokenNotYet {
		t.Errorf("not yet valid: got %v", err)
	}
	foreign, _ := other.Sign(good)
	if _, err := v.Verify(foreign, AudHub, now); err != ErrTokenSignature {
		t.Errorf("foreign key: got %v", err)
	}
	// Tampered payload keeps the old signature.
	parts := strings.Split(tok, ".")
	forged, _ := s.Sign(Claims{Sub: "admin", Aud: AudHub, Iat: now.Unix(), Exp: now.Add(time.Minute).Unix()})
	fparts := strings.Split(forged, ".")
	tampered := parts[0] + "." + fparts[1] + "." + parts[2]
	if _, err := v.Verify(tampered, AudHub, now); err != ErrTokenSignature {
		t.Errorf("tampered payload: got %v", err)
	}
	// "alg":"none" style token.
	none := b64url.EncodeToString([]byte(`{"alg":"none"}`)) + "." + parts[1] + "."
	if _, err := v.Verify(none, AudHub, now); err != ErrTokenMalformed {
		t.Errorf("alg none: got %v", err)
	}
	for _, junk := range []string{"", "a.b", "a.b.c.d", strings.Repeat("x", 5000)} {
		if _, err := v.Verify(junk, AudHub, now); err == nil {
			t.Errorf("junk %q accepted", junk)
		}
	}
	// Issuer mismatch: same key, different issuer on the verifier.
	v2 := NewVerifier("someone-else")
	v2.AddKey(s.kid, s.pub)
	if _, err := v2.Verify(tok, AudHub, now); err != ErrTokenIssuer {
		t.Errorf("issuer: got %v", err)
	}
}

func TestSignerKeyFilePersists(t *testing.T) {
	path := filepath.Join(t.TempDir(), "hub.key")
	a, created, err := LoadOrCreateSigner(path, "voxelhub")
	if err != nil || !created {
		t.Fatalf("first load: created=%v err=%v", created, err)
	}
	b, created, err := LoadOrCreateSigner(path, "voxelhub")
	if err != nil || created {
		t.Fatalf("second load: created=%v err=%v", created, err)
	}
	if a.kid != b.kid {
		t.Fatal("key changed across loads")
	}
	now := time.Now()
	tok, _ := a.Sign(Claims{Sub: "u", Aud: AudHub, Iat: now.Unix(), Exp: now.Add(time.Minute).Unix()})
	if _, err := b.Verifier().Verify(tok, AudHub, now); err != nil {
		t.Fatalf("token from first signer not valid for reloaded key: %v", err)
	}
	if err := os.WriteFile(path, []byte("not base64 !!"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := LoadOrCreateSigner(path, "voxelhub"); err == nil {
		t.Fatal("corrupt key file must be an error, not silently replaced")
	}
}

func TestOpaqueTokens(t *testing.T) {
	a, b := RandomToken(32), RandomToken(32)
	if a == b || len(a) != 43 {
		t.Fatalf("bad tokens %q %q", a, b)
	}
	if HashToken(a) == HashToken(b) || HashToken(a) != HashToken(a) || len(HashToken(a)) != 64 {
		t.Fatal("HashToken misbehaves")
	}
}
