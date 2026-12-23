package store

import (
	"context"
	"errors"
	"slices"

	"github.com/jackc/pgx/v5"
)

const requestSchema = `
CREATE TABLE IF NOT EXISTS hub_requests (
	id           TEXT PRIMARY KEY,
	user_id      TEXT NOT NULL REFERENCES hub_users(id) ON DELETE CASCADE,
	title        TEXT NOT NULL,
	status       TEXT NOT NULL,
	price        INTEGER NOT NULL DEFAULT 0,
	unread_user  BOOLEAN NOT NULL DEFAULT false,
	unread_admin BOOLEAN NOT NULL DEFAULT false,
	created_at   TIMESTAMPTZ NOT NULL,
	updated_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS hub_requests_user_idx ON hub_requests (user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS hub_request_messages (
	seq        BIGSERIAL PRIMARY KEY,
	id         TEXT NOT NULL UNIQUE,
	request_id TEXT NOT NULL REFERENCES hub_requests(id) ON DELETE CASCADE,
	from_admin BOOLEAN NOT NULL,
	body       TEXT NOT NULL,
	created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS hub_request_messages_request_idx ON hub_request_messages (request_id, seq);
`

var _ RequestStore = (*Postgres)(nil)

const requestSelect = `SELECT r.id, r.user_id, u.username, r.title, r.status, r.price, r.unread_user, r.unread_admin,
	r.created_at, r.updated_at FROM hub_requests r JOIN hub_users u ON u.id = r.user_id`

func scanRequest(row pgx.Row) (Request, error) {
	var r Request
	err := row.Scan(&r.ID, &r.UserID, &r.Username, &r.Title, &r.Status, &r.Price, &r.UnreadUser, &r.UnreadAdmin,
		&r.CreatedAt, &r.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Request{}, ErrNotFound
	}
	r.CreatedAt, r.UpdatedAt = r.CreatedAt.UTC(), r.UpdatedAt.UTC()
	return r, err
}

const insertMessage = `INSERT INTO hub_request_messages (id, request_id, from_admin, body, created_at)
	VALUES ($1, $2, $3, $4, $5)`

func (p *Postgres) CreateRequest(ctx context.Context, r Request, first Message) error {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if _, err = tx.Exec(ctx,
		`INSERT INTO hub_requests (id, user_id, title, status, price, unread_user, unread_admin, created_at, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		r.ID, r.UserID, r.Title, r.Status, r.Price, r.UnreadUser, r.UnreadAdmin, r.CreatedAt, r.UpdatedAt); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, insertMessage, first.ID, r.ID, first.FromAdmin, first.Body, first.CreatedAt); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (p *Postgres) RequestByID(ctx context.Context, id string) (Request, error) {
	return scanRequest(p.pool.QueryRow(ctx, requestSelect+` WHERE r.id = $1`, id))
}

func (p *Postgres) ListRequests(ctx context.Context, userID string, limit int) ([]Request, error) {
	rows, err := p.pool.Query(ctx,
		requestSelect+` WHERE ($1 = '' OR r.user_id = $1) ORDER BY r.updated_at DESC, r.id LIMIT $2`, userID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Request{}
	for rows.Next() {
		r, err := scanRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (p *Postgres) RequestMessages(ctx context.Context, requestID string) ([]Message, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT id, request_id, from_admin, body, created_at FROM hub_request_messages
		 WHERE request_id = $1 ORDER BY seq`, requestID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Message{}
	for rows.Next() {
		var m Message
		if err := rows.Scan(&m.ID, &m.RequestID, &m.FromAdmin, &m.Body, &m.CreatedAt); err != nil {
			return nil, err
		}
		m.CreatedAt = m.CreatedAt.UTC()
		out = append(out, m)
	}
	return out, rows.Err()
}

// UpdateRequest locks the row, so a player accepting and an admin changing the
// price at the same moment cannot both win.
func (p *Postgres) UpdateRequest(ctx context.Context, id string, c RequestChange) (Request, error) {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return Request{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	var status string
	var price int
	err = tx.QueryRow(ctx, `SELECT status, price FROM hub_requests WHERE id = $1 FOR UPDATE`, id).Scan(&status, &price)
	if errors.Is(err, pgx.ErrNoRows) {
		return Request{}, ErrNotFound
	}
	if err != nil {
		return Request{}, err
	}
	if (len(c.From) > 0 && !slices.Contains(c.From, status)) || (c.IfPrice != nil && *c.IfPrice != price) {
		return Request{}, ErrConflict
	}
	if c.Status != "" {
		status = c.Status
	}
	if c.Price != nil {
		price = *c.Price
	}
	if _, err = tx.Exec(ctx,
		`UPDATE hub_requests SET status = $2, price = $3, unread_user = unread_user OR $4,
		 unread_admin = unread_admin OR $5, updated_at = $6 WHERE id = $1`,
		id, status, price, c.NotifyUser, c.NotifyAdmin, c.At); err != nil {
		return Request{}, err
	}
	if m := c.Message; m != nil {
		if _, err = tx.Exec(ctx, insertMessage, m.ID, id, m.FromAdmin, m.Body, m.CreatedAt); err != nil {
			return Request{}, err
		}
	}
	r, err := scanRequest(tx.QueryRow(ctx, requestSelect+` WHERE r.id = $1`, id))
	if err != nil {
		return Request{}, err
	}
	return r, tx.Commit(ctx)
}

func (p *Postgres) MarkRequestRead(ctx context.Context, id string, admin bool) error {
	q := `UPDATE hub_requests SET unread_user = false WHERE id = $1`
	if admin {
		q = `UPDATE hub_requests SET unread_admin = false WHERE id = $1`
	}
	tag, err := p.pool.Exec(ctx, q, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}
