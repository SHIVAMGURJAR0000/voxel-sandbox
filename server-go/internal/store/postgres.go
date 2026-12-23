package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Postgres is the durable Store. It uses its own `hub_`-prefixed tables so it can
// share a database with the Node game server (which owns world_edits, arcade_stats,
// player_profiles and the legacy `users` table) without touching any of them.
type Postgres struct {
	pool *pgxpool.Pool
}

var _ Store = (*Postgres)(nil)

// schema is idempotent: every statement is safe to run on every boot.
//
// Usernames are unique ignoring case; the lowered copy lives in its own column
// (lowered by Go, same as the in-memory store) so the rule does not depend on the
// database's locale. hub_refresh_tokens has no foreign key to hub_users on purpose:
// the conformance suite (and any future token kind) may issue a token for a user
// that is created separately.
const schema = `
CREATE TABLE IF NOT EXISTS hub_users (
	id             TEXT PRIMARY KEY,
	username       TEXT NOT NULL,
	username_lower TEXT NOT NULL UNIQUE,
	display_name   TEXT NOT NULL DEFAULT '',
	skin_color     TEXT NOT NULL DEFAULT '',
	onboarded      BOOLEAN NOT NULL DEFAULT false,
	created_at     TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS hub_credentials (
	user_id TEXT NOT NULL REFERENCES hub_users(id) ON DELETE CASCADE,
	kind    TEXT NOT NULL,
	secret  TEXT NOT NULL,
	PRIMARY KEY (user_id, kind)
);
CREATE TABLE IF NOT EXISTS hub_refresh_tokens (
	hash       TEXT PRIMARY KEY,
	family_id  TEXT NOT NULL,
	user_id    TEXT NOT NULL,
	expires_at TIMESTAMPTZ NOT NULL,
	used_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS hub_refresh_tokens_family_idx ON hub_refresh_tokens (family_id);
CREATE INDEX IF NOT EXISTS hub_refresh_tokens_expires_idx ON hub_refresh_tokens (expires_at);
CREATE TABLE IF NOT EXISTS hub_revoked_families (
	family_id TEXT PRIMARY KEY
);
`

// NewPostgres connects (retrying for up to `wait`, so the hub can start before the
// database is ready), creates the tables if needed and returns the store.
// searchPath is optional and only used by tests to isolate each run in its own schema.
func NewPostgres(ctx context.Context, url string, wait time.Duration, searchPath string) (*Postgres, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("parse database url: %w", err)
	}
	// Connection poolers in transaction mode (Neon's "-pooler" host, PgBouncer) cannot keep
	// server-side prepared statements, which pgx would otherwise use. This mode works with
	// and without a pooler; transactions (used for every multi-step operation) are unaffected.
	cfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeExec
	cfg.MaxConns = 10
	cfg.MaxConnLifetime = time.Hour
	cfg.HealthCheckPeriod = 30 * time.Second
	if searchPath != "" {
		cfg.ConnConfig.RuntimeParams["search_path"] = searchPath
	}

	deadline := time.Now().Add(wait)
	var pool *pgxpool.Pool
	for {
		pool, err = pgxpool.NewWithConfig(ctx, cfg)
		if err == nil {
			pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			err = pool.Ping(pingCtx)
			cancel()
			if err == nil {
				break
			}
			pool.Close()
		}
		if time.Now().After(deadline) || ctx.Err() != nil {
			return nil, fmt.Errorf("database not reachable: %w", err)
		}
		time.Sleep(time.Second)
	}

	p := &Postgres{pool: pool}
	if err := p.migrate(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("create tables: %w", err)
	}
	return p, nil
}

func (p *Postgres) migrate(ctx context.Context) error {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck // no-op after Commit
	// Two hubs starting together must not race on CREATE TABLE IF NOT EXISTS.
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(7203801)`); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, schema); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, requestSchema); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Ping reports whether the database answers (used by the readiness check).
func (p *Postgres) Ping(ctx context.Context) error { return p.pool.Ping(ctx) }

func (p *Postgres) Close() { p.pool.Close() }

func isUniqueViolation(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "23505"
}

func (p *Postgres) CreateUser(ctx context.Context, u User, c Credential) error {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	_, err = tx.Exec(ctx,
		`INSERT INTO hub_users (id, username, username_lower, display_name, skin_color, onboarded, created_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		u.ID, u.Username, strings.ToLower(u.Username), u.Profile.DisplayName, u.Profile.SkinColor, u.Profile.Onboarded, u.CreatedAt)
	if err != nil {
		if isUniqueViolation(err) {
			return ErrUsernameTaken
		}
		return err
	}
	if _, err = tx.Exec(ctx,
		`INSERT INTO hub_credentials (user_id, kind, secret) VALUES ($1, $2, $3)`, u.ID, c.Kind, c.Secret); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

const userCols = `id, username, display_name, skin_color, onboarded, created_at`

func scanUser(row pgx.Row) (User, error) {
	var u User
	if err := row.Scan(&u.ID, &u.Username, &u.Profile.DisplayName, &u.Profile.SkinColor, &u.Profile.Onboarded, &u.CreatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return User{}, ErrNotFound
		}
		return User{}, err
	}
	u.CreatedAt = u.CreatedAt.UTC()
	return u, nil
}

func (p *Postgres) UserByID(ctx context.Context, id string) (User, error) {
	return scanUser(p.pool.QueryRow(ctx, `SELECT `+userCols+` FROM hub_users WHERE id = $1`, id))
}

func (p *Postgres) UserByUsername(ctx context.Context, username string) (User, Credential, error) {
	u, err := scanUser(p.pool.QueryRow(ctx,
		`SELECT `+userCols+` FROM hub_users WHERE username_lower = $1`, strings.ToLower(username)))
	if err != nil {
		return User{}, Credential{}, err
	}
	c := Credential{UserID: u.ID, Kind: CredPassword}
	err = p.pool.QueryRow(ctx,
		`SELECT secret FROM hub_credentials WHERE user_id = $1 AND kind = $2`, u.ID, CredPassword).Scan(&c.Secret)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return User{}, Credential{}, ErrNotFound
		}
		return User{}, Credential{}, err
	}
	return u, c, nil
}

func (p *Postgres) UpdateCredential(ctx context.Context, userID, kind, secret string) error {
	tag, err := p.pool.Exec(ctx,
		`UPDATE hub_credentials SET secret = $3 WHERE user_id = $1 AND kind = $2`, userID, kind, secret)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (p *Postgres) UpdateProfile(ctx context.Context, userID string, pr Profile) (User, error) {
	return scanUser(p.pool.QueryRow(ctx,
		`UPDATE hub_users SET display_name = $2, skin_color = $3, onboarded = $4 WHERE id = $1
		 RETURNING `+userCols, userID, pr.DisplayName, pr.SkinColor, pr.Onboarded))
}

func (p *Postgres) CreateRefresh(ctx context.Context, t RefreshToken) error {
	var used any
	if !t.UsedAt.IsZero() {
		used = t.UsedAt
	}
	_, err := p.pool.Exec(ctx,
		`INSERT INTO hub_refresh_tokens (hash, family_id, user_id, expires_at, used_at) VALUES ($1, $2, $3, $4, $5)`,
		t.Hash, t.FamilyID, t.UserID, t.ExpiresAt, used)
	return err
}

// ConsumeRefresh locks the token's row, so concurrent presentations of the same
// token are serialised: exactly one gets ConsumeOK and the rest see it as used.
func (p *Postgres) ConsumeRefresh(ctx context.Context, hash string, now time.Time) (RefreshToken, ConsumeStatus, error) {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return RefreshToken{}, ConsumeNotFound, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	t := RefreshToken{Hash: hash}
	var used *time.Time
	err = tx.QueryRow(ctx,
		`SELECT family_id, user_id, expires_at, used_at FROM hub_refresh_tokens WHERE hash = $1 FOR UPDATE`, hash).
		Scan(&t.FamilyID, &t.UserID, &t.ExpiresAt, &used)
	if errors.Is(err, pgx.ErrNoRows) {
		return RefreshToken{}, ConsumeNotFound, nil
	}
	if err != nil {
		return RefreshToken{}, ConsumeNotFound, err
	}
	if used != nil {
		t.UsedAt = *used
	}

	var revoked bool
	if err = tx.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM hub_revoked_families WHERE family_id = $1)`, t.FamilyID).Scan(&revoked); err != nil {
		return RefreshToken{}, ConsumeNotFound, err
	}
	if revoked || used != nil {
		// Someone replayed an old token: revoke the whole login.
		if _, err = tx.Exec(ctx,
			`INSERT INTO hub_revoked_families (family_id) VALUES ($1) ON CONFLICT DO NOTHING`, t.FamilyID); err != nil {
			return RefreshToken{}, ConsumeNotFound, err
		}
		if err = tx.Commit(ctx); err != nil {
			return RefreshToken{}, ConsumeNotFound, err
		}
		return RefreshToken{}, ConsumeReused, nil
	}
	if !now.Before(t.ExpiresAt) {
		return RefreshToken{}, ConsumeExpired, nil
	}
	if _, err = tx.Exec(ctx, `UPDATE hub_refresh_tokens SET used_at = $2 WHERE hash = $1`, hash, now); err != nil {
		return RefreshToken{}, ConsumeNotFound, err
	}
	if err = tx.Commit(ctx); err != nil {
		return RefreshToken{}, ConsumeNotFound, err
	}
	t.UsedAt = now
	t.ExpiresAt = t.ExpiresAt.UTC()
	return t, ConsumeOK, nil
}

func (p *Postgres) RevokeRefreshFamily(ctx context.Context, hash string) error {
	_, err := p.pool.Exec(ctx,
		`INSERT INTO hub_revoked_families (family_id)
		 SELECT family_id FROM hub_refresh_tokens WHERE hash = $1
		 ON CONFLICT DO NOTHING`, hash)
	return err
}

func (p *Postgres) DeleteExpiredRefresh(ctx context.Context, now time.Time) (int, error) {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	tag, err := tx.Exec(ctx, `DELETE FROM hub_refresh_tokens WHERE expires_at <= $1`, now)
	if err != nil {
		return 0, err
	}
	// A revoked family with no tokens left has nothing to protect any more.
	if _, err = tx.Exec(ctx,
		`DELETE FROM hub_revoked_families r
		 WHERE NOT EXISTS (SELECT 1 FROM hub_refresh_tokens t WHERE t.family_id = r.family_id)`); err != nil {
		return 0, err
	}
	if err = tx.Commit(ctx); err != nil {
		return 0, err
	}
	return int(tag.RowsAffected()), nil
}
