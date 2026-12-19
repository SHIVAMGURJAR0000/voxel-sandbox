// Package store defines what the hub needs from a database. The in-memory
// implementation is used first; Postgres will implement the same interface and
// run the same conformance suite (see storetest).
package store

import (
	"context"
	"errors"
	"time"
)

var (
	ErrNotFound      = errors.New("store: not found")
	ErrUsernameTaken = errors.New("store: username taken")
)

// Profile is what onboarding collects.
type Profile struct {
	DisplayName string `json:"displayName"`
	SkinColor   string `json:"skinColor"`
	Onboarded   bool   `json:"onboarded"`
}

// User is an account. ID is internal and never changes; the username is only a
// login handle, so it can be renamed later without touching anything that
// refers to the user.
type User struct {
	ID        string    `json:"id"`
	Username  string    `json:"username"`
	Profile   Profile   `json:"profile"`
	CreatedAt time.Time `json:"createdAt"`
}

// Credential kinds. Credentials live apart from users so email or Google
// sign-in can be added later as new kinds without changing the user record.
const CredPassword = "password"

// Credential is one way a user can prove who they are. For CredPassword the
// secret is an argon2id PHC string (or a wrapped legacy hash).
type Credential struct {
	UserID string
	Kind   string
	Secret string
}

// RefreshToken is the server-side record of an opaque refresh token. Only the
// SHA-256 of the token is stored. Tokens issued from the same login share a
// FamilyID, which is how reuse of an old token revokes the whole login.
type RefreshToken struct {
	Hash      string
	FamilyID  string
	UserID    string
	ExpiresAt time.Time
	UsedAt    time.Time // zero until rotated
}

// ConsumeStatus is the result of presenting a refresh token.
type ConsumeStatus int

const (
	ConsumeOK ConsumeStatus = iota
	ConsumeNotFound
	ConsumeExpired
	// ConsumeReused: the token was already rotated (or its family revoked).
	// Someone is replaying an old token; the whole family has been revoked.
	ConsumeReused
)

// Store is the persistence interface. Every method must be safe for
// concurrent use.
type Store interface {
	// CreateUser stores the user and its first credential atomically.
	// Usernames are unique ignoring case; otherwise ErrUsernameTaken.
	CreateUser(ctx context.Context, u User, c Credential) error
	UserByID(ctx context.Context, id string) (User, error)
	// UserByUsername looks up ignoring case and returns the password credential.
	UserByUsername(ctx context.Context, username string) (User, Credential, error)
	UpdateCredential(ctx context.Context, userID, kind, secret string) error
	UpdateProfile(ctx context.Context, userID string, p Profile) (User, error)

	CreateRefresh(ctx context.Context, t RefreshToken) error
	// ConsumeRefresh atomically checks the token and, if usable, marks it used.
	ConsumeRefresh(ctx context.Context, hash string, now time.Time) (RefreshToken, ConsumeStatus, error)
	// RevokeRefreshFamily revokes the family the token belongs to (logout).
	// Unknown tokens are not an error.
	RevokeRefreshFamily(ctx context.Context, hash string) error
	// DeleteExpiredRefresh drops expired records and returns how many.
	DeleteExpiredRefresh(ctx context.Context, now time.Time) (int, error)
}
