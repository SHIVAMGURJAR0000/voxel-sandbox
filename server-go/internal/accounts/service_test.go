package accounts

import (
	"context"
	"errors"
	"testing"
	"time"

	"voxelhub/internal/auth"
	"voxelhub/internal/store"
)

type env struct {
	svc *Service
	st  *store.Memory
	now time.Time
}

func newEnv(t *testing.T) *env {
	t.Helper()
	h, err := auth.NewHasher(auth.PasswordParams{Memory: 64, Time: 1, Threads: 1, SaltLen: 16, KeyLen: 32}, 4)
	if err != nil {
		t.Fatal(err)
	}
	sg, _, err := auth.LoadOrCreateSigner("", "voxelhub")
	if err != nil {
		t.Fatal(err)
	}
	e := &env{st: store.NewMemory(), now: time.Unix(1_700_000_000, 0)}
	e.svc = New(e.st, h, sg, Config{})
	e.svc.Now = func() time.Time { return e.now }
	return e
}

var ctx = context.Background()

func TestRegisterValidation(t *testing.T) {
	e := newEnv(t)
	for _, name := range []string{"ab", "has space", "way_too_long_username_here", "bad-char!", ""} {
		if _, err := e.svc.Register(ctx, name, "password1"); !errors.Is(err, ErrInvalidUsername) {
			t.Errorf("username %q: got %v", name, err)
		}
	}
	for _, pw := range []string{"", "short", string(make([]byte, 129)), "bad\xffutf8"} {
		if _, err := e.svc.Register(ctx, "validname", pw); !errors.Is(err, ErrInvalidPassword) {
			t.Errorf("password %q: got %v", pw, err)
		}
	}
}

func TestRegisterThenLogin(t *testing.T) {
	e := newEnv(t)
	s, err := e.svc.Register(ctx, "Alice", "secret-pw")
	if err != nil {
		t.Fatal(err)
	}
	if s.User.Username != "Alice" || s.User.Profile.DisplayName != "Alice" || s.User.Profile.Onboarded {
		t.Fatalf("bad new user: %+v", s.User)
	}
	claims, err := e.svc.VerifyAccess(s.AccessToken)
	if err != nil || claims.Sub != s.User.ID {
		t.Fatalf("access token: %+v %v", claims, err)
	}
	if _, err := e.svc.Register(ctx, "alice", "other-pw1"); !errors.Is(err, ErrUsernameTaken) {
		t.Fatalf("duplicate (different case): %v", err)
	}

	in, err := e.svc.Login(ctx, "ALICE", "secret-pw")
	if err != nil || in.User.ID != s.User.ID {
		t.Fatalf("login: %+v %v", in, err)
	}
	if _, err := e.svc.Login(ctx, "alice", "wrong-pw"); !errors.Is(err, ErrBadCredentials) {
		t.Fatalf("wrong password: %v", err)
	}
	if _, err := e.svc.Login(ctx, "nobody", "secret-pw"); !errors.Is(err, ErrBadCredentials) {
		t.Fatalf("unknown user must look identical to wrong password: %v", err)
	}
}

func TestAccessTokenExpires(t *testing.T) {
	e := newEnv(t)
	s, _ := e.svc.Register(ctx, "bobby", "secret-pw")
	e.now = e.now.Add(16 * time.Minute)
	if _, err := e.svc.VerifyAccess(s.AccessToken); !errors.Is(err, auth.ErrTokenExpired) {
		t.Fatalf("want expired, got %v", err)
	}
}

func TestRefreshRotationAndReuse(t *testing.T) {
	e := newEnv(t)
	s0, _ := e.svc.Register(ctx, "carol", "secret-pw")

	s1, err := e.svc.Refresh(ctx, s0.RefreshToken)
	if err != nil || s1.RefreshToken == s0.RefreshToken || s1.AccessToken == "" {
		t.Fatalf("refresh: %+v %v", s1, err)
	}
	// Replaying the first token is theft: it must fail AND kill the new token.
	if _, err := e.svc.Refresh(ctx, s0.RefreshToken); !errors.Is(err, ErrInvalidRefresh) {
		t.Fatalf("replay: %v", err)
	}
	if _, err := e.svc.Refresh(ctx, s1.RefreshToken); !errors.Is(err, ErrInvalidRefresh) {
		t.Fatalf("family should be revoked after reuse: %v", err)
	}
	// A fresh login is a separate family and is unaffected.
	other, _ := e.svc.Login(ctx, "carol", "secret-pw")
	if _, err := e.svc.Refresh(ctx, other.RefreshToken); err != nil {
		t.Fatalf("independent login broken: %v", err)
	}
}

func TestRefreshExpiryAndGarbage(t *testing.T) {
	e := newEnv(t)
	s, _ := e.svc.Register(ctx, "dave_x", "secret-pw")
	for _, junk := range []string{"", "nope", string(make([]byte, 500))} {
		if _, err := e.svc.Refresh(ctx, junk); !errors.Is(err, ErrInvalidRefresh) {
			t.Errorf("junk %q: %v", junk, err)
		}
	}
	e.now = e.now.Add(31 * 24 * time.Hour)
	if _, err := e.svc.Refresh(ctx, s.RefreshToken); !errors.Is(err, ErrInvalidRefresh) {
		t.Fatalf("expired refresh: %v", err)
	}
}

func TestLogoutRevokesLogin(t *testing.T) {
	e := newEnv(t)
	s, _ := e.svc.Register(ctx, "erin_x", "secret-pw")
	if err := e.svc.Logout(ctx, s.RefreshToken); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Refresh(ctx, s.RefreshToken); !errors.Is(err, ErrInvalidRefresh) {
		t.Fatalf("refresh after logout: %v", err)
	}
	if err := e.svc.Logout(ctx, "garbage"); err != nil {
		t.Fatalf("logout with unknown token must be a no-op: %v", err)
	}
}

func TestLegacyAccountLogsInAndIsUpgraded(t *testing.T) {
	e := newEnv(t)
	const salt = "00112233445566778899aabbccddeeff"
	const hash = "bfd3c42e8e6199d66807327db5e0f66f2e8514480dfe347faf5258c841e89077a41a5c3f9d0118670e0d13df1f52879ca6268f67774a05f358aaf6d65bd49d5e"
	if err := e.svc.ImportLegacy(ctx, "oldtimer", salt, hash); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Login(ctx, "oldtimer", "wrong-one"); !errors.Is(err, ErrBadCredentials) {
		t.Fatalf("wrong password on legacy account: %v", err)
	}
	if _, err := e.svc.Login(ctx, "oldtimer", "hunter22"); err != nil {
		t.Fatalf("legacy login: %v", err)
	}
	_, c, _ := e.st.UserByUsername(ctx, "oldtimer")
	if len(c.Secret) < 10 || c.Secret[:10] != "$argon2id$" {
		t.Fatalf("credential was not upgraded to argon2id: %.30s", c.Secret)
	}
	if _, err := e.svc.Login(ctx, "oldtimer", "hunter22"); err != nil {
		t.Fatalf("login after upgrade: %v", err)
	}
}

func TestUpdateProfile(t *testing.T) {
	e := newEnv(t)
	s, _ := e.svc.Register(ctx, "frank_y", "secret-pw")
	u, err := e.svc.UpdateProfile(ctx, s.User.ID, ProfileInput{DisplayName: "  Frank O'Neil ", SkinColor: "#AABBCC"})
	if err != nil || u.Profile.DisplayName != "Frank O'Neil" || u.Profile.SkinColor != "#aabbcc" || !u.Profile.Onboarded {
		t.Fatalf("update: %+v %v", u, err)
	}
	bad := []ProfileInput{
		{"x", "#aabbcc"}, {"<script>", "#aabbcc"}, {"Good Name", "red"}, {"Good Name", "#abc"},
		{"A very long display name indeed", "#aabbcc"}, {" ", "#aabbcc"},
	}
	for _, in := range bad {
		if _, err := e.svc.UpdateProfile(ctx, s.User.ID, in); !errors.Is(err, ErrInvalidProfile) {
			t.Errorf("%+v: got %v", in, err)
		}
	}
	if _, err := e.svc.UpdateProfile(ctx, "ghost", ProfileInput{"Okay", "#aabbcc"}); !errors.Is(err, ErrNoUser) {
		t.Fatalf("missing user: %v", err)
	}
}
