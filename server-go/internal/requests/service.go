// Package requests is the rules of feature requests: who may do what, and when.
// A player describes what they want, an admin answers with a price, the player
// accepts or declines, and the admin marks it paid and then delivered. No money
// moves through this program.
package requests

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"voxelhub/internal/apperr"
	"voxelhub/internal/auth"
	"voxelhub/internal/store"
)

const (
	maxTitle    = 80
	maxText     = 1500
	maxPrice    = 1_000_000
	maxOpen     = 5   // unfinished requests per player
	maxMessages = 200 // per request
)

var (
	ErrNotFound = apperr.New(http.StatusNotFound, "not_found", "That request does not exist.")
	ErrChanged  = apperr.New(http.StatusConflict, "changed", "This request has changed. Please look at it again.")
	errTitle    = apperr.New(http.StatusBadRequest, "bad_title", "Give it a title of 3 to 80 characters.")
	errText     = apperr.New(http.StatusBadRequest, "bad_text", "Write 1 to 1500 characters.")
	errPrice    = apperr.New(http.StatusBadRequest, "bad_price", "The price must be between 1 and 1000000.")
	errStatus   = apperr.New(http.StatusBadRequest, "bad_status", "Unknown status.")
	errTooMany  = apperr.New(http.StatusConflict, "too_many", "You already have 5 open requests. Wait for one to finish.")
	errFull     = apperr.New(http.StatusConflict, "full", "This conversation is full. Please start a new request.")
)

// Caller is who is asking.
type Caller struct {
	ID    string
	Admin bool
}

type Service struct {
	store store.RequestStore
	now   func() time.Time
}

func New(s store.RequestStore) *Service { return &Service{store: s, now: time.Now} }

// clean trims the text and drops control characters, keeping line breaks.
func clean(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if r != '\n' && unicode.IsControl(r) {
			return -1
		}
		return r
	}, s))
}

func text(s string) (string, error) {
	s = clean(s)
	if n := utf8.RuneCountInString(s); n < 1 || n > maxText {
		return "", errText
	}
	return s, nil
}

func finished(status string) bool {
	return status == store.RequestDelivered || status == store.RequestDeclined || status == store.RequestClosed
}

func (s *Service) Create(ctx context.Context, who Caller, title, details string) (store.Request, error) {
	title = strings.ReplaceAll(clean(title), "\n", " ")
	if n := utf8.RuneCountInString(title); n < 3 || n > maxTitle {
		return store.Request{}, errTitle
	}
	details, err := text(details)
	if err != nil {
		return store.Request{}, err
	}
	mine, err := s.store.ListRequests(ctx, who.ID, 100)
	if err != nil {
		return store.Request{}, err
	}
	open := 0
	for _, r := range mine {
		if !finished(r.Status) {
			open++
		}
	}
	if open >= maxOpen {
		return store.Request{}, errTooMany
	}
	now := s.now().UTC().Truncate(time.Microsecond)
	r := store.Request{ID: auth.NewID(), UserID: who.ID, Title: title, Status: store.RequestNew,
		UnreadAdmin: true, CreatedAt: now, UpdatedAt: now}
	first := store.Message{ID: auth.NewID(), RequestID: r.ID, Body: details, CreatedAt: now}
	if err := s.store.CreateRequest(ctx, r, first); err != nil {
		return store.Request{}, err
	}
	return r, nil
}

// Mine lists the caller's own requests; All lists everybody's and is for admins.
func (s *Service) Mine(ctx context.Context, who Caller) ([]store.Request, error) {
	return s.store.ListRequests(ctx, who.ID, 100)
}

func (s *Service) All(ctx context.Context, who Caller) ([]store.Request, error) {
	if !who.Admin {
		return nil, ErrNotFound
	}
	return s.store.ListRequests(ctx, "", 500)
}

// Unread counts the requests with something new for the caller.
func (s *Service) Unread(ctx context.Context, who Caller) (int, error) {
	userID := who.ID
	if who.Admin {
		userID = ""
	}
	list, err := s.store.ListRequests(ctx, userID, 500)
	if err != nil {
		return 0, err
	}
	n := 0
	for _, r := range list {
		if (who.Admin && r.UnreadAdmin) || (r.UserID == who.ID && r.UnreadUser) {
			n++
		}
	}
	return n, nil
}

// find returns the request if the caller may see it. Somebody else's looks missing.
func (s *Service) find(ctx context.Context, who Caller, id string) (store.Request, error) {
	r, err := s.store.RequestByID(ctx, id)
	if errors.Is(err, store.ErrNotFound) || (err == nil && !who.Admin && r.UserID != who.ID) {
		return store.Request{}, ErrNotFound
	}
	return r, err
}

// Open returns a request with its conversation and marks it read.
func (s *Service) Open(ctx context.Context, who Caller, id string) (store.Request, []store.Message, error) {
	r, err := s.find(ctx, who, id)
	if err != nil {
		return r, nil, err
	}
	msgs, err := s.store.RequestMessages(ctx, id)
	if err != nil {
		return r, nil, err
	}
	if r.UserID == who.ID && r.UnreadUser {
		if err := s.store.MarkRequestRead(ctx, id, false); err != nil {
			return r, nil, err
		}
		r.UnreadUser = false
	}
	if who.Admin && r.UnreadAdmin {
		if err := s.store.MarkRequestRead(ctx, id, true); err != nil {
			return r, nil, err
		}
		r.UnreadAdmin = false
	}
	return r, msgs, nil
}

func (s *Service) apply(ctx context.Context, id string, c store.RequestChange) (store.Request, error) {
	c.At = s.now().UTC().Truncate(time.Microsecond)
	if c.Message != nil {
		c.Message.ID, c.Message.RequestID, c.Message.CreatedAt = auth.NewID(), id, c.At
	}
	r, err := s.store.UpdateRequest(ctx, id, c)
	switch {
	case errors.Is(err, store.ErrNotFound):
		return r, ErrNotFound
	case errors.Is(err, store.ErrConflict):
		return r, ErrChanged
	}
	return r, err
}

func (s *Service) room(ctx context.Context, id string) error {
	msgs, err := s.store.RequestMessages(ctx, id)
	if err == nil && len(msgs) >= maxMessages {
		return errFull
	}
	return err
}

// Say adds a message. An admin writing about their own request speaks as admin.
func (s *Service) Say(ctx context.Context, who Caller, id, body string) (store.Request, error) {
	if _, err := s.find(ctx, who, id); err != nil {
		return store.Request{}, err
	}
	body, err := text(body)
	if err != nil {
		return store.Request{}, err
	}
	if err := s.room(ctx, id); err != nil {
		return store.Request{}, err
	}
	return s.apply(ctx, id, store.RequestChange{
		Message:     &store.Message{FromAdmin: who.Admin, Body: body},
		NotifyUser:  who.Admin,
		NotifyAdmin: !who.Admin,
	})
}

// Quote is an admin's answer with a price; it needs the player's yes again.
func (s *Service) Quote(ctx context.Context, who Caller, id, body string, price int) (store.Request, error) {
	if !who.Admin {
		return store.Request{}, ErrNotFound
	}
	if price < 1 || price > maxPrice {
		return store.Request{}, errPrice
	}
	body, err := text(body)
	if err != nil {
		return store.Request{}, err
	}
	if err := s.room(ctx, id); err != nil {
		return store.Request{}, err
	}
	return s.apply(ctx, id, store.RequestChange{
		From:       []string{store.RequestNew, store.RequestQuoted, store.RequestAccepted, store.RequestDeclined},
		Status:     store.RequestQuoted,
		Price:      &price,
		Message:    &store.Message{FromAdmin: true, Body: body},
		NotifyUser: true,
	})
}

// Answer is the player's yes or no. A yes carries the price they were shown, so
// that they never agree to a price that changed meanwhile.
func (s *Service) Answer(ctx context.Context, who Caller, id string, accept bool, price int) (store.Request, error) {
	r, err := s.find(ctx, who, id)
	if err != nil {
		return r, err
	}
	if r.UserID != who.ID {
		return store.Request{}, ErrNotFound // only the player can agree to pay
	}
	c := store.RequestChange{From: []string{store.RequestQuoted}, Status: store.RequestDeclined, NotifyAdmin: true}
	if accept {
		c.Status, c.IfPrice = store.RequestAccepted, &price
	}
	return s.apply(ctx, id, c)
}

// SetStatus is the admin's bookkeeping: paid, delivered or closed.
func (s *Service) SetStatus(ctx context.Context, who Caller, id, status string) (store.Request, error) {
	if !who.Admin {
		return store.Request{}, ErrNotFound
	}
	from := map[string][]string{
		store.RequestPaid:      {store.RequestAccepted},
		store.RequestDelivered: {store.RequestPaid},
		store.RequestClosed:    {store.RequestNew, store.RequestQuoted, store.RequestAccepted, store.RequestDeclined},
	}[status]
	if from == nil {
		return store.Request{}, errStatus
	}
	return s.apply(ctx, id, store.RequestChange{From: from, Status: status, NotifyUser: true})
}
