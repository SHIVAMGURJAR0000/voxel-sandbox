package store

import (
	"context"
	"strings"
	"sync"
	"time"
)

// Memory is an in-process Store. Data is lost on restart, which is fine for
// development and for the first deployment while accounts are few.
type Memory struct {
	mu      sync.Mutex
	users   map[string]User       // by ID
	byName  map[string]string     // lower(username) -> ID
	creds   map[string]Credential // userID + "\x00" + kind
	refresh map[string]*RefreshToken
	revoked map[string]struct{} // revoked family IDs

	requests map[string]Request   // feature requests, see requests.go
	messages map[string][]Message // by request ID
}

var _ Store = (*Memory)(nil)

func NewMemory() *Memory {
	return &Memory{
		users:   map[string]User{},
		byName:  map[string]string{},
		creds:   map[string]Credential{},
		refresh: map[string]*RefreshToken{},
		revoked: map[string]struct{}{},
	}
}

func credKey(userID, kind string) string { return userID + "\x00" + kind }

func (m *Memory) CreateUser(_ context.Context, u User, c Credential) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	key := strings.ToLower(u.Username)
	if _, taken := m.byName[key]; taken {
		return ErrUsernameTaken
	}
	c.UserID = u.ID
	m.users[u.ID] = u
	m.byName[key] = u.ID
	m.creds[credKey(u.ID, c.Kind)] = c
	return nil
}

func (m *Memory) UserByID(_ context.Context, id string) (User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[id]
	if !ok {
		return User{}, ErrNotFound
	}
	return u, nil
}

func (m *Memory) UserByUsername(_ context.Context, username string) (User, Credential, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	id, ok := m.byName[strings.ToLower(username)]
	if !ok {
		return User{}, Credential{}, ErrNotFound
	}
	c, ok := m.creds[credKey(id, CredPassword)]
	if !ok {
		return User{}, Credential{}, ErrNotFound
	}
	return m.users[id], c, nil
}

func (m *Memory) UpdateCredential(_ context.Context, userID, kind, secret string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	k := credKey(userID, kind)
	c, ok := m.creds[k]
	if !ok {
		return ErrNotFound
	}
	c.Secret = secret
	m.creds[k] = c
	return nil
}

func (m *Memory) UpdateProfile(_ context.Context, userID string, p Profile) (User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[userID]
	if !ok {
		return User{}, ErrNotFound
	}
	u.Profile = p
	m.users[userID] = u
	return u, nil
}

func (m *Memory) CreateRefresh(_ context.Context, t RefreshToken) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := t
	m.refresh[t.Hash] = &cp
	return nil
}

func (m *Memory) ConsumeRefresh(_ context.Context, hash string, now time.Time) (RefreshToken, ConsumeStatus, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.refresh[hash]
	if !ok {
		return RefreshToken{}, ConsumeNotFound, nil
	}
	_, revoked := m.revoked[t.FamilyID]
	if revoked || !t.UsedAt.IsZero() {
		m.revoked[t.FamilyID] = struct{}{}
		return RefreshToken{}, ConsumeReused, nil
	}
	if !now.Before(t.ExpiresAt) {
		return RefreshToken{}, ConsumeExpired, nil
	}
	t.UsedAt = now
	return *t, ConsumeOK, nil
}

func (m *Memory) RevokeRefreshFamily(_ context.Context, hash string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if t, ok := m.refresh[hash]; ok {
		m.revoked[t.FamilyID] = struct{}{}
	}
	return nil
}

func (m *Memory) DeleteExpiredRefresh(_ context.Context, now time.Time) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	live := map[string]struct{}{}
	for h, t := range m.refresh {
		if !now.Before(t.ExpiresAt) {
			delete(m.refresh, h)
			n++
			continue
		}
		live[t.FamilyID] = struct{}{}
	}
	// A revoked family with no tokens left has nothing to protect any more.
	for fam := range m.revoked {
		if _, ok := live[fam]; !ok {
			delete(m.revoked, fam)
		}
	}
	return n, nil
}
