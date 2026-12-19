// Package accounts implements sign-up, login, sessions and profiles.
package accounts

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"voxelhub/internal/apperr"
	"voxelhub/internal/auth"
	"voxelhub/internal/store"
)

// Errors shown to clients.
var (
	ErrInvalidUsername = apperr.New(http.StatusBadRequest, "invalid_username", "Username must be 3-20 characters: letters, numbers, underscore only.")
	ErrInvalidPassword = apperr.New(http.StatusBadRequest, "invalid_password", "Password must be 6-128 characters.")
	ErrUsernameTaken   = apperr.New(http.StatusConflict, "username_taken", "That username is already taken.")
	ErrBadCredentials  = apperr.New(http.StatusUnauthorized, "bad_credentials", "Incorrect username or password.")
	ErrInvalidRefresh  = apperr.New(http.StatusUnauthorized, "invalid_refresh", "Session expired. Please log in again.")
	ErrInvalidProfile  = apperr.New(http.StatusBadRequest, "invalid_profile", "Name must be 2-20 characters (letters, numbers, spaces, _ - . and apostrophe) and skin colour like #c68642.")
	ErrNoUser          = apperr.New(http.StatusUnauthorized, "no_user", "Account not found.")
)

var (
	usernameRE = regexp.MustCompile(`^[A-Za-z0-9_]{3,20}$`)
	skinRE     = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	// letters, digits, spaces and a few safe punctuation marks - no markup characters
	displayRE = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} _.'-]*$`)
)

const (
	minPassword      = 6 // same as the old registry, so existing accounts stay valid
	maxPassword      = 128
	defaultSkinColor = "#c68642"
)

// Config sets token lifetimes.
type Config struct {
	AccessTTL  time.Duration // default 15 minutes
	RefreshTTL time.Duration // default 30 days
}

// Session is what a successful login returns.
type Session struct {
	AccessToken  string     `json:"accessToken"`
	RefreshToken string     `json:"refreshToken"`
	ExpiresIn    int        `json:"expiresIn"` // access token lifetime, seconds
	User         store.User `json:"user"`
}

type Service struct {
	store  store.Store
	hasher *auth.Hasher
	signer *auth.Signer
	cfg    Config
	// Now is replaceable in tests.
	Now func() time.Time
}

func New(st store.Store, h *auth.Hasher, s *auth.Signer, cfg Config) *Service {
	if cfg.AccessTTL == 0 {
		cfg.AccessTTL = 15 * time.Minute
	}
	if cfg.RefreshTTL == 0 {
		cfg.RefreshTTL = 30 * 24 * time.Hour
	}
	return &Service{store: st, hasher: h, signer: s, cfg: cfg, Now: time.Now}
}

func validPassword(p string) bool {
	return len(p) >= minPassword && len(p) <= maxPassword && utf8.ValidString(p)
}

// Register creates an account and logs it in.
func (s *Service) Register(ctx context.Context, username, password string) (Session, error) {
	if !usernameRE.MatchString(username) {
		return Session{}, ErrInvalidUsername
	}
	if !validPassword(password) {
		return Session{}, ErrInvalidPassword
	}
	secret, err := s.hasher.Hash(ctx, password)
	if err != nil {
		return Session{}, err
	}
	u := s.newUser(username)
	if err := s.store.CreateUser(ctx, u, store.Credential{Kind: store.CredPassword, Secret: secret}); err != nil {
		if errors.Is(err, store.ErrUsernameTaken) {
			return Session{}, ErrUsernameTaken
		}
		return Session{}, err
	}
	return s.issue(ctx, u, auth.NewID())
}

func (s *Service) newUser(username string) store.User {
	return store.User{
		ID: auth.NewID(), Username: username, CreatedAt: s.Now().UTC(),
		Profile: store.Profile{DisplayName: username, SkinColor: defaultSkinColor},
	}
}

// ImportLegacy adds an account from the old Node registry, keeping its scrypt
// hash. The user's first successful login upgrades it to argon2id.
func (s *Service) ImportLegacy(ctx context.Context, username, saltHex, hashHex string) error {
	secret, err := auth.LegacyScryptSecret(saltHex, hashHex)
	if err != nil {
		return err
	}
	err = s.store.CreateUser(ctx, s.newUser(username), store.Credential{Kind: store.CredPassword, Secret: secret})
	if errors.Is(err, store.ErrUsernameTaken) {
		return ErrUsernameTaken
	}
	return err
}

// Login checks a username and password and starts a new session.
func (s *Service) Login(ctx context.Context, username, password string) (Session, error) {
	if len(username) > 64 || len(password) > maxPassword {
		return Session{}, ErrBadCredentials
	}
	u, cred, err := s.store.UserByUsername(ctx, username)
	if errors.Is(err, store.ErrNotFound) {
		s.hasher.VerifyDummy(ctx, password) // same cost as a real check
		return Session{}, ErrBadCredentials
	}
	if err != nil {
		return Session{}, err
	}
	res, err := s.hasher.Verify(ctx, password, cred.Secret)
	if err != nil {
		return Session{}, err
	}
	if !res.OK {
		return Session{}, ErrBadCredentials
	}
	if res.NeedsRehash {
		// Best effort: a failure here must not block a correct login.
		if secret, herr := s.hasher.Hash(ctx, password); herr == nil {
			if uerr := s.store.UpdateCredential(ctx, u.ID, store.CredPassword, secret); uerr != nil {
				slog.Warn("password rehash not saved", "user", u.ID, "err", uerr)
			}
		}
	}
	return s.issue(ctx, u, auth.NewID())
}

// Refresh trades a refresh token for a new access token and a new refresh
// token. The old refresh token stops working. If an already-used token is
// presented, the whole login (every token in its family) is revoked.
func (s *Service) Refresh(ctx context.Context, refreshToken string) (Session, error) {
	if refreshToken == "" || len(refreshToken) > 128 {
		return Session{}, ErrInvalidRefresh
	}
	tok, status, err := s.store.ConsumeRefresh(ctx, auth.HashToken(refreshToken), s.Now())
	if err != nil {
		return Session{}, err
	}
	if status == store.ConsumeReused {
		slog.Warn("refresh token reuse detected; login revoked")
	}
	if status != store.ConsumeOK {
		return Session{}, ErrInvalidRefresh
	}
	u, err := s.store.UserByID(ctx, tok.UserID)
	if errors.Is(err, store.ErrNotFound) {
		return Session{}, ErrInvalidRefresh
	}
	if err != nil {
		return Session{}, err
	}
	return s.issue(ctx, u, tok.FamilyID)
}

// Logout revokes the login a refresh token belongs to. Access tokens already
// issued stay valid until they expire (at most AccessTTL).
func (s *Service) Logout(ctx context.Context, refreshToken string) error {
	if refreshToken == "" || len(refreshToken) > 128 {
		return nil
	}
	return s.store.RevokeRefreshFamily(ctx, auth.HashToken(refreshToken))
}

// VerifyAccess validates an access token and returns its claims.
func (s *Service) VerifyAccess(token string) (auth.Claims, error) {
	return s.signer.Verifier().Verify(token, auth.AudHub, s.Now())
}

// User returns the account with the given ID.
func (s *Service) User(ctx context.Context, id string) (store.User, error) {
	u, err := s.store.UserByID(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		return store.User{}, ErrNoUser
	}
	return u, err
}

// ProfileInput is the onboarding form.
type ProfileInput struct {
	DisplayName string `json:"displayName"`
	SkinColor   string `json:"skinColor"`
}

// UpdateProfile saves the name and skin colour and marks onboarding done.
func (s *Service) UpdateProfile(ctx context.Context, userID string, in ProfileInput) (store.User, error) {
	name := strings.TrimSpace(in.DisplayName)
	n := utf8.RuneCountInString(name)
	if n < 2 || n > 20 || !displayRE.MatchString(name) || !skinRE.MatchString(in.SkinColor) {
		return store.User{}, ErrInvalidProfile
	}
	u, err := s.store.UpdateProfile(ctx, userID, store.Profile{
		DisplayName: name, SkinColor: strings.ToLower(in.SkinColor), Onboarded: true,
	})
	if errors.Is(err, store.ErrNotFound) {
		return store.User{}, ErrNoUser
	}
	return u, err
}

func (s *Service) issue(ctx context.Context, u store.User, family string) (Session, error) {
	now := s.Now()
	access, err := s.signer.Sign(auth.Claims{
		Sub: u.ID, Aud: auth.AudHub, Name: u.Username,
		Iat: now.Unix(), Exp: now.Add(s.cfg.AccessTTL).Unix(), Jti: auth.NewID(),
	})
	if err != nil {
		return Session{}, err
	}
	refresh := auth.RandomToken(32)
	err = s.store.CreateRefresh(ctx, store.RefreshToken{
		Hash: auth.HashToken(refresh), FamilyID: family, UserID: u.ID, ExpiresAt: now.Add(s.cfg.RefreshTTL),
	})
	if err != nil {
		return Session{}, err
	}
	return Session{AccessToken: access, RefreshToken: refresh, ExpiresIn: int(s.cfg.AccessTTL.Seconds()), User: u}, nil
}
