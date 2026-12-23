package store_test

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"voxelhub/internal/store"
	"voxelhub/internal/store/storetest"
)

// Runs the same conformance suite as the in-memory store, against a real Postgres.
// Set HUB_TEST_DATABASE_URL to run it (skipped otherwise), e.g.
//
//	HUB_TEST_DATABASE_URL=postgres://user:pass@localhost:55432/dbname go test ./internal/store/
//
// Every sub-test gets its own throwaway schema, so nothing in the database is touched.
func TestPostgresConformance(t *testing.T) {
	url := os.Getenv("HUB_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("HUB_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer admin.Close(ctx)

	storetest.Run(t, func(t *testing.T) store.Store {
		b := make([]byte, 6)
		_, _ = rand.Read(b)
		schema := "hubtest_" + hex.EncodeToString(b)
		if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
			t.Fatal(err)
		}
		pg, err := store.NewPostgres(ctx, url, 5*time.Second, schema)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			pg.Close()
			_, _ = admin.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE")
		})
		return pg
	})
}

func TestPostgresRequests(t *testing.T) {
	url := os.Getenv("HUB_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("HUB_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	schema := "hubtest_requests"
	_, _ = admin.Exec(ctx, "DROP SCHEMA IF EXISTS "+schema+" CASCADE")
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE") //nolint:errcheck
	pg, err := store.NewPostgres(ctx, url, 5*time.Second, schema)
	if err != nil {
		t.Fatal(err)
	}
	defer pg.Close()
	storetest.RunRequests(t, pg)
}

// Accounts must survive a restart: that is the whole point of this store.
func TestPostgresSurvivesReconnect(t *testing.T) {
	url := os.Getenv("HUB_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("HUB_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	schema := "hubtest_persist"
	_, _ = admin.Exec(ctx, "DROP SCHEMA IF EXISTS "+schema+" CASCADE")
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE") //nolint:errcheck

	a, err := store.NewPostgres(ctx, url, 5*time.Second, schema)
	if err != nil {
		t.Fatal(err)
	}
	u := store.User{ID: "p1", Username: "Persist", CreatedAt: time.Now().UTC(), Profile: store.Profile{DisplayName: "P", SkinColor: "#fff"}}
	if err := a.CreateUser(ctx, u, store.Credential{Kind: store.CredPassword, Secret: "hash"}); err != nil {
		t.Fatal(err)
	}
	a.Close()

	b, err := store.NewPostgres(ctx, url, 5*time.Second, schema) // a second boot re-runs the migration
	if err != nil {
		t.Fatal(err)
	}
	defer b.Close()
	got, c, err := b.UserByUsername(ctx, "persist")
	if err != nil || got.ID != "p1" || c.Secret != "hash" {
		t.Fatalf("account lost across restart: %+v %+v %v", got, c, err)
	}
}
