// Package storetest is a conformance suite any store.Store must pass. The
// Postgres implementation will call Run with its own constructor.
package storetest

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"voxelhub/internal/store"
)

func user(id, name string) store.User {
	return store.User{ID: id, Username: name, CreatedAt: time.Unix(1700000000, 0).UTC(),
		Profile: store.Profile{DisplayName: name, SkinColor: "#aabbcc"}}
}

func cred(secret string) store.Credential {
	return store.Credential{Kind: store.CredPassword, Secret: secret}
}

// Run executes the suite. newStore must return an empty store each call.
func Run(t *testing.T, newStore func(t *testing.T) store.Store) {
	ctx := context.Background()

	t.Run("users", func(t *testing.T) {
		s := newStore(t)
		if err := s.CreateUser(ctx, user("u1", "Alice"), cred("s1")); err != nil {
			t.Fatal(err)
		}
		if err := s.CreateUser(ctx, user("u2", "aLiCe"), cred("s2")); !errors.Is(err, store.ErrUsernameTaken) {
			t.Fatalf("case-insensitive duplicate: got %v", err)
		}
		u, c, err := s.UserByUsername(ctx, "ALICE")
		if err != nil || u.ID != "u1" || c.Secret != "s1" || c.UserID != "u1" {
			t.Fatalf("lookup: %+v %+v %v", u, c, err)
		}
		if u.Username != "Alice" {
			t.Fatalf("display casing lost: %q", u.Username)
		}
		if _, _, err := s.UserByUsername(ctx, "nobody"); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("missing user: %v", err)
		}
		if _, err := s.UserByID(ctx, "nope"); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("missing id: %v", err)
		}
		if err := s.UpdateCredential(ctx, "u1", store.CredPassword, "s9"); err != nil {
			t.Fatal(err)
		}
		if _, c, _ = s.UserByUsername(ctx, "alice"); c.Secret != "s9" {
			t.Fatalf("credential not updated: %q", c.Secret)
		}
		if err := s.UpdateCredential(ctx, "ghost", store.CredPassword, "x"); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("update credential of missing user: %v", err)
		}
		up, err := s.UpdateProfile(ctx, "u1", store.Profile{DisplayName: "Al", SkinColor: "#112233", Onboarded: true})
		if err != nil || up.Profile.DisplayName != "Al" || !up.Profile.Onboarded {
			t.Fatalf("profile update: %+v %v", up, err)
		}
		if got, _ := s.UserByID(ctx, "u1"); got.Profile.SkinColor != "#112233" {
			t.Fatalf("profile not persisted: %+v", got)
		}
		if _, err := s.UpdateProfile(ctx, "ghost", store.Profile{}); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("profile of missing user: %v", err)
		}
	})

	t.Run("concurrent same username", func(t *testing.T) {
		s := newStore(t)
		var wg sync.WaitGroup
		var mu sync.Mutex
		ok := 0
		for i := 0; i < 20; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				if s.CreateUser(ctx, user(fmt.Sprintf("id%d", i), "racer"), cred("x")) == nil {
					mu.Lock()
					ok++
					mu.Unlock()
				}
			}(i)
		}
		wg.Wait()
		if ok != 1 {
			t.Fatalf("%d creations succeeded, want exactly 1", ok)
		}
	})

	t.Run("refresh rotation", func(t *testing.T) {
		s := newStore(t)
		now := time.Unix(1700000000, 0).UTC()
		exp := now.Add(time.Hour)
		_ = s.CreateRefresh(ctx, store.RefreshToken{Hash: "h1", FamilyID: "f1", UserID: "u1", ExpiresAt: exp})

		tok, st, err := s.ConsumeRefresh(ctx, "h1", now)
		if err != nil || st != store.ConsumeOK || tok.UserID != "u1" || tok.FamilyID != "f1" {
			t.Fatalf("first use: %+v %v %v", tok, st, err)
		}
		// Rotation: the new token in the same family works...
		_ = s.CreateRefresh(ctx, store.RefreshToken{Hash: "h2", FamilyID: "f1", UserID: "u1", ExpiresAt: exp})
		// ...but replaying the old one is reuse and kills the family, new token included.
		if _, st, _ = s.ConsumeRefresh(ctx, "h1", now); st != store.ConsumeReused {
			t.Fatalf("replay: got %v", st)
		}
		if _, st, _ = s.ConsumeRefresh(ctx, "h2", now); st != store.ConsumeReused {
			t.Fatalf("family should be revoked, got %v", st)
		}
		if _, st, _ = s.ConsumeRefresh(ctx, "unknown", now); st != store.ConsumeNotFound {
			t.Fatalf("unknown: got %v", st)
		}
	})

	t.Run("refresh expiry and revoke", func(t *testing.T) {
		s := newStore(t)
		now := time.Unix(1700000000, 0).UTC()
		_ = s.CreateRefresh(ctx, store.RefreshToken{Hash: "e", FamilyID: "fe", UserID: "u", ExpiresAt: now.Add(time.Minute)})
		if _, st, _ := s.ConsumeRefresh(ctx, "e", now.Add(time.Minute)); st != store.ConsumeExpired {
			t.Fatalf("expired: got %v", st)
		}
		_ = s.CreateRefresh(ctx, store.RefreshToken{Hash: "r", FamilyID: "fr", UserID: "u", ExpiresAt: now.Add(time.Hour)})
		if err := s.RevokeRefreshFamily(ctx, "r"); err != nil {
			t.Fatal(err)
		}
		if _, st, _ := s.ConsumeRefresh(ctx, "r", now); st != store.ConsumeReused {
			t.Fatalf("revoked token: got %v", st)
		}
		if err := s.RevokeRefreshFamily(ctx, "nope"); err != nil {
			t.Fatalf("revoking unknown token must not error: %v", err)
		}
		n, err := s.DeleteExpiredRefresh(ctx, now.Add(30*time.Minute))
		if err != nil || n != 1 {
			t.Fatalf("delete expired: n=%d err=%v", n, err)
		}
		// 'r' is still live, so its revocation must still hold.
		if _, st, _ := s.ConsumeRefresh(ctx, "r", now); st != store.ConsumeReused {
			t.Fatalf("revocation lost by cleanup: got %v", st)
		}
	})

	t.Run("concurrent refresh consume", func(t *testing.T) {
		s := newStore(t)
		now := time.Unix(1700000000, 0).UTC()
		_ = s.CreateRefresh(ctx, store.RefreshToken{Hash: "c", FamilyID: "fc", UserID: "u", ExpiresAt: now.Add(time.Hour)})
		var wg sync.WaitGroup
		var mu sync.Mutex
		ok := 0
		for i := 0; i < 20; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, st, _ := s.ConsumeRefresh(ctx, "c", now); st == store.ConsumeOK {
					mu.Lock()
					ok++
					mu.Unlock()
				}
			}()
		}
		wg.Wait()
		if ok != 1 {
			t.Fatalf("%d concurrent consumes succeeded, want exactly 1", ok)
		}
	})
}
