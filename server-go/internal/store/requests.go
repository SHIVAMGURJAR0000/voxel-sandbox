package store

import (
	"context"
	"errors"
	"slices"
	"sort"
	"time"
)

// Feature requests: what a player asks to have built, and the conversation about
// it. Two tables: the request (status, price) and its messages.

// Request statuses.
const (
	RequestNew       = "new"       // sent, not priced yet
	RequestQuoted    = "quoted"    // we named a price
	RequestAccepted  = "accepted"  // the player said yes, payment pending
	RequestDeclined  = "declined"  // the player said no
	RequestPaid      = "paid"      // payment received (marked by an admin)
	RequestDelivered = "delivered" // built and switched on
	RequestClosed    = "closed"    // we will not do it
)

// ErrConflict: the request is no longer in the state the change expected.
var ErrConflict = errors.New("store: request changed")

type Request struct {
	ID          string
	UserID      string
	Username    string // filled in on reads
	Title       string
	Status      string
	Price       int // in rupees; 0 = not priced
	UnreadUser  bool
	UnreadAdmin bool
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

type Message struct {
	ID        string
	RequestID string
	FromAdmin bool
	Body      string
	CreatedAt time.Time
}

// RequestChange is applied in one step: the check, the new values and the message.
type RequestChange struct {
	From        []string // allowed current statuses; empty = any
	IfPrice     *int     // and only at this price
	Status      string   // "" keeps the status
	Price       *int     // nil keeps the price
	Message     *Message
	NotifyUser  bool
	NotifyAdmin bool
	At          time.Time
}

// RequestStore is implemented by the same stores as Store.
type RequestStore interface {
	CreateRequest(ctx context.Context, r Request, first Message) error
	RequestByID(ctx context.Context, id string) (Request, error)
	// ListRequests returns the newest activity first; userID "" means everybody's.
	ListRequests(ctx context.Context, userID string, limit int) ([]Request, error)
	RequestMessages(ctx context.Context, requestID string) ([]Message, error)
	// UpdateRequest returns ErrNotFound, or ErrConflict if From or IfPrice do not match.
	UpdateRequest(ctx context.Context, id string, c RequestChange) (Request, error)
	MarkRequestRead(ctx context.Context, id string, admin bool) error
}

var _ RequestStore = (*Memory)(nil)

func (m *Memory) CreateRequest(_ context.Context, r Request, first Message) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.users[r.UserID]; !ok {
		return ErrNotFound
	}
	if m.requests == nil {
		m.requests = map[string]Request{}
		m.messages = map[string][]Message{}
	}
	first.RequestID = r.ID
	m.requests[r.ID] = r
	m.messages[r.ID] = []Message{first}
	return nil
}

func (m *Memory) withName(r Request) Request {
	r.Username = m.users[r.UserID].Username
	return r
}

func (m *Memory) RequestByID(_ context.Context, id string) (Request, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.requests[id]
	if !ok {
		return Request{}, ErrNotFound
	}
	return m.withName(r), nil
}

func (m *Memory) ListRequests(_ context.Context, userID string, limit int) ([]Request, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []Request{}
	for _, r := range m.requests {
		if userID == "" || r.UserID == userID {
			out = append(out, m.withName(r))
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].UpdatedAt.Equal(out[j].UpdatedAt) {
			return out[i].UpdatedAt.After(out[j].UpdatedAt)
		}
		return out[i].ID < out[j].ID
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (m *Memory) RequestMessages(_ context.Context, requestID string) ([]Message, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Clone(m.messages[requestID]), nil
}

func (m *Memory) UpdateRequest(_ context.Context, id string, c RequestChange) (Request, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.requests[id]
	if !ok {
		return Request{}, ErrNotFound
	}
	if (len(c.From) > 0 && !slices.Contains(c.From, r.Status)) || (c.IfPrice != nil && *c.IfPrice != r.Price) {
		return Request{}, ErrConflict
	}
	if c.Status != "" {
		r.Status = c.Status
	}
	if c.Price != nil {
		r.Price = *c.Price
	}
	r.UnreadUser = r.UnreadUser || c.NotifyUser
	r.UnreadAdmin = r.UnreadAdmin || c.NotifyAdmin
	r.UpdatedAt = c.At
	m.requests[id] = r
	if c.Message != nil {
		msg := *c.Message
		msg.RequestID = id
		m.messages[id] = append(m.messages[id], msg)
	}
	return m.withName(r), nil
}

func (m *Memory) MarkRequestRead(_ context.Context, id string, admin bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.requests[id]
	if !ok {
		return ErrNotFound
	}
	if admin {
		r.UnreadAdmin = false
	} else {
		r.UnreadUser = false
	}
	m.requests[id] = r
	return nil
}
