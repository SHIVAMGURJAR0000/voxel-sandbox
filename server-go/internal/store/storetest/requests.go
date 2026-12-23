package storetest

import (
	"context"
	"errors"
	"testing"
	"time"

	"voxelhub/internal/store"
)

// RunRequests checks the feature-request tables of an empty store.
func RunRequests(t *testing.T, s interface {
	store.Store
	store.RequestStore
}) {
	ctx := context.Background()
	at := time.Unix(1700000000, 0).UTC()
	for _, u := range []store.User{user("ru1", "Asker"), user("ru2", "Other")} {
		if err := s.CreateUser(ctx, u, cred("x")); err != nil {
			t.Fatal(err)
		}
	}
	add := func(id, userID string, when time.Time) {
		r := store.Request{ID: id, UserID: userID, Title: "A world " + id, Status: store.RequestNew,
			UnreadAdmin: true, CreatedAt: when, UpdatedAt: when}
		if err := s.CreateRequest(ctx, r, store.Message{ID: id + "-m1", Body: "please\nbuild", CreatedAt: when}); err != nil {
			t.Fatal(err)
		}
	}
	add("r1", "ru1", at)
	add("r2", "ru2", at.Add(time.Minute))

	mine, err := s.ListRequests(ctx, "ru1", 10)
	if err != nil || len(mine) != 1 || mine[0].ID != "r1" || mine[0].Username != "Asker" || !mine[0].CreatedAt.Equal(at) {
		t.Fatalf("own list: %+v %v", mine, err)
	}
	all, err := s.ListRequests(ctx, "", 10)
	if err != nil || len(all) != 2 || all[0].ID != "r2" {
		t.Fatalf("everybody's, newest first: %+v %v", all, err)
	}

	price := 499
	r, err := s.UpdateRequest(ctx, "r1", store.RequestChange{From: []string{store.RequestNew}, Status: store.RequestQuoted,
		Price: &price, NotifyUser: true, At: at.Add(time.Hour),
		Message: &store.Message{ID: "r1-m2", FromAdmin: true, Body: "it costs this", CreatedAt: at.Add(time.Hour)}})
	if err != nil || r.Status != store.RequestQuoted || r.Price != 499 || !r.UnreadUser || !r.UnreadAdmin {
		t.Fatalf("quote: %+v %v", r, err)
	}
	msgs, err := s.RequestMessages(ctx, "r1")
	if err != nil || len(msgs) != 2 || msgs[0].Body != "please\nbuild" || !msgs[1].FromAdmin {
		t.Fatalf("messages in order: %+v %v", msgs, err)
	}

	old := 300
	if _, err := s.UpdateRequest(ctx, "r1", store.RequestChange{IfPrice: &old, Status: store.RequestAccepted, At: at}); !errors.Is(err, store.ErrConflict) {
		t.Fatalf("accepting an old price: %v", err)
	}
	if _, err := s.UpdateRequest(ctx, "r1", store.RequestChange{From: []string{store.RequestPaid}, Status: store.RequestDelivered, At: at}); !errors.Is(err, store.ErrConflict) {
		t.Fatalf("wrong state: %v", err)
	}
	if r, _ = s.RequestByID(ctx, "r1"); r.Status != store.RequestQuoted || r.Price != 499 {
		t.Fatalf("a refused change changed something: %+v", r)
	}
	if err := s.MarkRequestRead(ctx, "r1", false); err != nil {
		t.Fatal(err)
	}
	if r, _ = s.RequestByID(ctx, "r1"); r.UnreadUser || !r.UnreadAdmin {
		t.Fatalf("read flags: %+v", r)
	}
	if _, err := s.RequestByID(ctx, "nope"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}
	if _, err := s.UpdateRequest(ctx, "nope", store.RequestChange{At: at}); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("missing update: %v", err)
	}
}
