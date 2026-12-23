// Command hub is the Voxel Sandbox account, lobby and room service.
//
//	go run ./cmd/hub                       # local development (HUB_DEV=1 style defaults)
//	HUB_SERVER_SECRET=... go run ./cmd/hub -key hub.key -origins https://play.example.com
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"voxelhub/internal/accounts"
	"voxelhub/internal/auth"
	"voxelhub/internal/httpapi"
	"voxelhub/internal/requests"
	"voxelhub/internal/rooms"
	"voxelhub/internal/store"
)

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// parseOfficial reads "code=Name[=capacity],code2=Name2".
func parseOfficial(spec string) ([]rooms.OfficialWorld, error) {
	var out []rooms.OfficialWorld
	for _, part := range strings.Split(spec, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		f := strings.Split(part, "=")
		if len(f) < 2 || len(f) > 3 {
			return nil, fmt.Errorf("official world %q: want code=Name or code=Name=capacity", part)
		}
		capacity := 16
		if len(f) == 3 {
			n, err := strconv.Atoi(f[2])
			if err != nil {
				return nil, fmt.Errorf("official world %q: bad capacity", part)
			}
			capacity = n
		}
		out = append(out, rooms.OfficialWorld{Code: f[0], Name: f[1], Capacity: capacity})
	}
	return out, nil
}

func main() {
	var (
		addr     = flag.String("addr", envOr("HUB_ADDR", ":8091"), "listen address")
		keyPath  = flag.String("key", envOr("HUB_KEY_FILE", ""), "path of the token signing key file (created if missing); empty = ephemeral key, tokens die on restart")
		origins  = flag.String("origins", envOr("HUB_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000"), "comma-separated browser origins allowed to call the API (* = any)")
		official = flag.String("official", envOr("HUB_OFFICIAL", "main=Official World=16"), "always-on public worlds: code=Name[=capacity],...")
		admins   = flag.String("admins", envOr("HUB_ADMINS", ""), "comma-separated usernames that may answer feature requests (register the account first)")
		maxRooms = flag.Int("max-rooms", 3, "player rooms one account may own")
		emptyTTL = flag.Duration("empty-ttl", 10*time.Minute, "delete a player room after it has been empty this long")
		hashMem  = flag.Int("hash-concurrency", 4, "max password hashes at once (each uses 64 MiB)")
		proxy    = flag.Bool("trust-proxy", false, "read client IP from X-Forwarded-For (only behind your own reverse proxy)")
		dev      = flag.Bool("dev", os.Getenv("HUB_DEV") == "1", "development mode: allows the default game-server secret and the in-memory store")
		dbURL    = flag.String("db", envOr("HUB_DATABASE_URL", ""), "Postgres URL for accounts and sessions (required unless -dev; without it everything is lost on restart)")
	)
	flag.Parse()
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stderr, nil)))

	secret := os.Getenv("HUB_SERVER_SECRET")
	if secret == "" {
		if !*dev {
			fatal("HUB_SERVER_SECRET is not set. Game servers need it to register; set a long random value (or run with -dev for local work).")
		}
		secret = "dev-secret"
		slog.Warn("using the built-in development game-server secret; never do this in production")
	}
	if !*dev && len(secret) < 16 {
		fatal("HUB_SERVER_SECRET must be at least 16 characters")
	}

	signer, created, err := auth.LoadOrCreateSigner(*keyPath, "voxelhub")
	if err != nil {
		fatal("signing key: " + err.Error())
	}
	switch {
	case *keyPath == "":
		slog.Warn("no -key file: using an ephemeral signing key, every login is lost on restart")
	case created:
		slog.Info("created a new signing key", "path", *keyPath)
	}

	hasher, err := auth.NewHasher(auth.DefaultPasswordParams, *hashMem)
	if err != nil {
		fatal("password hasher: " + err.Error())
	}
	worlds, err := parseOfficial(*official)
	if err != nil {
		fatal(err.Error())
	}
	rm, err := rooms.New(rooms.Config{MaxRoomsPerOwner: *maxRooms, EmptyTTL: *emptyTTL, Official: worlds})
	if err != nil {
		fatal("rooms: " + err.Error())
	}

	var st interface {
		store.Store
		store.RequestStore
	}
	switch {
	case *dbURL != "":
		dbCtx, cancelDB := context.WithTimeout(context.Background(), 60*time.Second)
		pg, err := store.NewPostgres(dbCtx, *dbURL, 45*time.Second, "")
		cancelDB()
		if err != nil {
			fatal("database: " + err.Error())
		}
		defer pg.Close()
		st = pg
		slog.Info("accounts stored in Postgres")
	case *dev:
		st = store.NewMemory()
		slog.Warn("no database: accounts and sessions are kept in memory and lost on restart (dev only)")
	default:
		fatal("HUB_DATABASE_URL is not set. Accounts would be lost on every restart; point it at Postgres (or run with -dev for local work).")
	}
	acc := accounts.New(st, hasher, signer, accounts.Config{})
	api := httpapi.New(httpapi.Config{
		ServerSecret:   secret,
		AllowedOrigins: strings.Split(*origins, ","),
		TrustProxy:     *proxy,
		Requests:       requests.New(st),
		Admins:         strings.Split(*admins, ","),
	}, acc, rm, signer)

	srv := &http.Server{
		Addr:              *addr,
		Handler:           api.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() { // housekeeping
		t := time.NewTicker(5 * time.Second)
		defer t.Stop()
		var lastPurge time.Time
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				rm.Sweep()
				if time.Since(lastPurge) > time.Hour {
					lastPurge = time.Now()
					if n, err := st.DeleteExpiredRefresh(ctx, time.Now()); err == nil && n > 0 {
						slog.Info("purged expired refresh tokens", "count", n)
					}
				}
			}
		}
	}()

	go func() {
		slog.Info("hub listening", "addr", *addr, "official", len(worlds))
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			fatal("server: " + err.Error())
		}
	}()

	<-ctx.Done()
	slog.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}

func fatal(msg string) {
	fmt.Fprintln(os.Stderr, "hub: "+msg)
	os.Exit(1)
}
