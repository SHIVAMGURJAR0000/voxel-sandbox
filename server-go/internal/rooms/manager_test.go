package rooms

import (
	"errors"
	"strings"
	"testing"
	"time"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time          { return c.t }
func (c *clock) advance(d time.Duration) { c.t = c.t.Add(d) }

func newMgr(t *testing.T, cfg Config) (*Manager, *clock) {
	t.Helper()
	if cfg.Official == nil {
		cfg.Official = []OfficialWorld{{Code: "main", Name: "Official World", Capacity: 3}}
	}
	m, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	c := &clock{t: time.Unix(1_700_000_000, 0)}
	m.now = c.now
	return m, c
}

func srv(id string) ServerInfo {
	return ServerInfo{ID: id, Name: id, WsURL: "wss://" + id + ".example/ws"}
}

func TestCreateNeedsALiveServer(t *testing.T) {
	m, c := newMgr(t, Config{})
	if _, err := m.Create("u1", "Ann", CreateParams{Name: "My room"}); !errors.Is(err, ErrNoServer) {
		t.Fatalf("no servers: %v", err)
	}
	m.Heartbeat(srv("g1"), nil)
	v, err := m.Create("u1", "Ann", CreateParams{Name: "My room"})
	if err != nil || len(v.Code) != 6 || v.Capacity != 8 || v.Visibility != Public || v.Kind != Player {
		t.Fatalf("create: %+v %v", v, err)
	}
	if strings.ContainsAny(v.Code, "ILO01") {
		t.Fatalf("ambiguous characters in code %q", v.Code)
	}
	c.advance(time.Minute) // server missed its heartbeats
	if _, err := m.Create("u2", "Bob", CreateParams{Name: "Other"}); !errors.Is(err, ErrNoServer) {
		t.Fatalf("stale server must not count: %v", err)
	}
}

func TestCreateValidationAndOwnerLimit(t *testing.T) {
	m, _ := newMgr(t, Config{})
	m.Heartbeat(srv("g1"), nil)
	for _, p := range []CreateParams{
		{Name: "ab"}, {Name: "<b>bold</b>"}, {Name: strings.Repeat("x", 33)},
		{Name: "Fine name", Visibility: "secret"},
	} {
		if _, err := m.Create("u1", "Ann", p); !errors.Is(err, ErrInvalidRoom) {
			t.Errorf("%+v: %v", p, err)
		}
	}
	for _, n := range []int{1, 17, -3} {
		if _, err := m.Create("u1", "Ann", CreateParams{Name: "Fine name", Capacity: n}); !errors.Is(err, ErrInvalidSize) {
			t.Errorf("capacity %d: %v", n, err)
		}
	}
	for i := 0; i < 3; i++ {
		if _, err := m.Create("u1", "Ann", CreateParams{Name: "Room one"}); err != nil {
			t.Fatalf("room %d: %v", i, err)
		}
	}
	if _, err := m.Create("u1", "Ann", CreateParams{Name: "Room four"}); !errors.Is(err, ErrRoomLimit) {
		t.Fatalf("limit: %v", err)
	}
	if _, err := m.Create("u2", "Bob", CreateParams{Name: "Bob room"}); err != nil {
		t.Fatalf("another owner must be unaffected: %v", err)
	}
}

func TestListHidesPrivateAndOrders(t *testing.T) {
	m, _ := newMgr(t, Config{})
	m.Heartbeat(srv("g1"), nil)
	priv, _ := m.Create("u1", "Ann", CreateParams{Name: "Secret", Visibility: Private})
	pub, _ := m.Create("u1", "Ann", CreateParams{Name: "Open house"})
	own := m.List("u1")
	if len(own) != 3 {
		t.Fatalf("an owner must see their own private room: %+v", own)
	}
	if other := m.List("someone-else"); len(other) != 2 {
		t.Fatalf("other users must not: %+v", other)
	}
	list := m.List("")
	if len(list) != 2 || list[0].Kind != Official || list[1].Code != pub.Code {
		t.Fatalf("list: %+v", list)
	}
	for _, v := range list {
		if v.Code == priv.Code {
			t.Fatal("private room leaked into the lobby list")
		}
	}
	if v, err := m.Get(strings.ToLower(priv.Code)); err != nil || v.Name != "Secret" {
		t.Fatalf("private room by code (any case): %+v %v", v, err)
	}
	if _, err := m.Get("ZZZZZZ"); !errors.Is(err, ErrRoomNotFound) {
		t.Fatalf("unknown code: %v", err)
	}
}

func TestAdmitCapacityIncludesTicketHolds(t *testing.T) {
	m, c := newMgr(t, Config{})
	m.Heartbeat(srv("g1"), nil)
	// "main" holds 3.
	for _, u := range []string{"a", "b", "c"} {
		if _, err := m.Admit(u, "MAIN"); err != nil {
			t.Fatalf("admit %s: %v", u, err)
		}
	}
	if _, err := m.Admit("d", "main"); !errors.Is(err, ErrRoomFull) {
		t.Fatalf("held seats must count toward capacity: %v", err)
	}
	// Someone who already has a seat can ask again (reconnect) without being refused.
	if _, err := m.Admit("a", "MAIN"); err != nil {
		t.Fatalf("re-admit holder: %v", err)
	}
	// Holds expire if the ticket is never used.
	c.advance(61 * time.Second)
	m.Heartbeat(srv("g1"), nil)
	if _, err := m.Admit("d", "MAIN"); err != nil {
		t.Fatalf("expired holds should free seats: %v", err)
	}
}

func TestHeartbeatConvertsHoldsToPresence(t *testing.T) {
	m, c := newMgr(t, Config{})
	m.Heartbeat(srv("g1"), nil)
	for _, u := range []string{"a", "b"} {
		m.Admit(u, "MAIN")
	}
	m.Heartbeat(srv("g1"), []Occupancy{{Code: "MAIN", Players: []string{"a", "b"}}})
	c.advance(2 * time.Minute) // far past the hold TTL
	m.Heartbeat(srv("g1"), []Occupancy{{Code: "MAIN", Players: []string{"a", "b"}}})
	v, _ := m.Get("MAIN")
	if v.Players != 2 {
		t.Fatalf("players inside must stay counted after holds expire: %d", v.Players)
	}
	// One leaves.
	m.Heartbeat(srv("g1"), []Occupancy{{Code: "MAIN", Players: []string{"a"}}})
	if v, _ = m.Get("MAIN"); v.Players != 1 {
		t.Fatalf("after leave: %d", v.Players)
	}
	// Server reports nothing for the room: nobody is inside.
	m.Heartbeat(srv("g1"), nil)
	if v, _ = m.Get("MAIN"); v.Players != 0 {
		t.Fatalf("after empty report: %d", v.Players)
	}
}

func TestEmptyRoomsExpireButOfficialStay(t *testing.T) {
	m, c := newMgr(t, Config{EmptyTTL: 10 * time.Minute})
	m.Heartbeat(srv("g1"), nil)
	empty, _ := m.Create("u1", "Ann", CreateParams{Name: "Ghost town"})
	busy, _ := m.Create("u2", "Bob", CreateParams{Name: "Busy place"})
	m.Admit("p", busy.Code)
	m.Heartbeat(srv("g1"), []Occupancy{{Code: busy.Code, Players: []string{"p"}}})

	c.advance(11 * time.Minute)
	m.Heartbeat(srv("g1"), []Occupancy{{Code: busy.Code, Players: []string{"p"}}})
	m.Sweep()

	if _, err := m.Get(empty.Code); !errors.Is(err, ErrRoomNotFound) {
		t.Fatalf("empty room should have expired: %v", err)
	}
	if _, err := m.Get(busy.Code); err != nil {
		t.Fatalf("occupied room must stay: %v", err)
	}
	if _, err := m.Get("MAIN"); err != nil {
		t.Fatalf("official world must never expire: %v", err)
	}
	// The server is told to shut the expired room down.
	d := m.Heartbeat(srv("g1"), nil)
	if len(d.Close) != 1 || d.Close[0] != empty.Code {
		t.Fatalf("close directive: %+v", d)
	}
	if d = m.Heartbeat(srv("g1"), nil); len(d.Close) != 0 {
		t.Fatalf("directive must be delivered once: %+v", d)
	}
}

func TestBanAndKick(t *testing.T) {
	m, _ := newMgr(t, Config{})
	m.Heartbeat(srv("g1"), nil)
	r, _ := m.Create("owner", "Olly", CreateParams{Name: "Olly's place"})
	m.Admit("troll", r.Code)
	m.Heartbeat(srv("g1"), []Occupancy{{Code: r.Code, Players: []string{"troll"}}})

	if err := m.Ban("someone-else", r.Code, "troll"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("non-owner ban: %v", err)
	}
	if err := m.Ban("owner", r.Code, "owner"); !errors.Is(err, ErrBadTarget) {
		t.Fatalf("self ban: %v", err)
	}
	if err := m.Ban("owner", r.Code, "troll"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Admit("troll", r.Code); !errors.Is(err, ErrBanned) {
		t.Fatalf("banned user admitted: %v", err)
	}
	d := m.Heartbeat(srv("g1"), []Occupancy{{Code: r.Code, Players: []string{"troll"}}})
	if len(d.Kick) != 1 || d.Kick[0].UserID != "troll" || d.Kick[0].Room != r.Code {
		t.Fatalf("kick directive: %+v", d)
	}
	if err := m.Unban("owner", r.Code, "troll"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Admit("troll", r.Code); err != nil {
		t.Fatalf("unbanned user refused: %v", err)
	}
	if err := m.Ban("owner", "MAIN", "x"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("official worlds have no owner to ban for: %v", err)
	}
}

func TestDelete(t *testing.T) {
	m, _ := newMgr(t, Config{})
	m.Heartbeat(srv("g1"), nil)
	r, _ := m.Create("owner", "Olly", CreateParams{Name: "Temporary"})
	if err := m.Delete("other", r.Code); !errors.Is(err, ErrForbidden) {
		t.Fatalf("non-owner delete: %v", err)
	}
	if err := m.Delete("owner", "MAIN"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("official delete: %v", err)
	}
	if err := m.Delete("owner", r.Code); err != nil {
		t.Fatal(err)
	}
	if err := m.Delete("owner", r.Code); !errors.Is(err, ErrRoomNotFound) {
		t.Fatalf("second delete: %v", err)
	}
	if d := m.Heartbeat(srv("g1"), nil); len(d.Close) != 1 {
		t.Fatalf("server should be told to close it: %+v", d)
	}
}

func TestRoomsSpreadAcrossServersAndMoveWhenServerDies(t *testing.T) {
	m, c := newMgr(t, Config{})
	m.Heartbeat(srv("g1"), nil)
	m.Heartbeat(srv("g2"), nil)
	a, _ := m.Create("u1", "A", CreateParams{Name: "Room A"})
	b, _ := m.Create("u2", "B", CreateParams{Name: "Room B"})
	adA, _ := m.Admit("x", a.Code)
	adB, _ := m.Admit("x", b.Code)
	if adA.WsURL == adB.WsURL {
		t.Fatalf("two rooms should land on different servers: %s", adA.WsURL)
	}
	// g2 dies; only g1 keeps heartbeating.
	c.advance(30 * time.Second)
	m.Heartbeat(srv("g1"), nil)
	ad, err := m.Admit("y", b.Code)
	if err != nil || ad.WsURL != srv("g1").WsURL {
		t.Fatalf("room should move to the live server: %+v %v", ad, err)
	}
	c.advance(30 * time.Second)
	if _, err := m.Admit("z", b.Code); !errors.Is(err, ErrNoServer) {
		t.Fatalf("no live server at all: %v", err)
	}
}

func TestHeartbeatClosesUnknownOrForeignRooms(t *testing.T) {
	m, _ := newMgr(t, Config{})
	m.Heartbeat(srv("g1"), nil)
	m.Heartbeat(srv("g2"), nil)
	r, _ := m.Create("u1", "A", CreateParams{Name: "Room A"})
	owner := m.rooms[r.Code].ServerID
	other := "g1"
	if owner == "g1" {
		other = "g2"
	}
	d := m.Heartbeat(srv(other), []Occupancy{{Code: r.Code, Players: []string{"x"}}, {Code: "NOPE22", Players: nil}})
	if len(d.Close) != 2 {
		t.Fatalf("both the foreign and the unknown room must be closed: %+v", d)
	}
	if v, _ := m.Get(r.Code); v.Players != 0 {
		t.Fatal("a non-owning server must not be able to fill a room")
	}
}

// A one-world-per-process game server must never be handed player rooms, and
// must be able to pin the official world it runs.
func TestSingleRoomServerIsPinnedAndNeverGetsPlayerRooms(t *testing.T) {
	m, _ := newMgr(t, Config{})
	pinned := ServerInfo{ID: "solo", Name: "solo", WsURL: "ws://solo/ws", MaxRooms: 1, Fixed: []string{"main"}}
	m.Heartbeat(pinned, nil)

	if _, err := m.Create("u1", "Ann", CreateParams{Name: "Player room"}); !errors.Is(err, ErrNoServer) {
		t.Fatalf("player room placed on a one-room server: %v", err)
	}
	ad, err := m.Admit("a", "MAIN")
	if err != nil || ad.WsURL != "ws://solo/ws" {
		t.Fatalf("official world should resolve to the pinned server: %+v %v", ad, err)
	}
	// A general server appears: player rooms go there, MAIN stays put.
	m.Heartbeat(srv("big"), nil)
	r, err := m.Create("u1", "Ann", CreateParams{Name: "Player room"})
	if err != nil {
		t.Fatal(err)
	}
	if ad, _ = m.Admit("b", r.Code); ad.WsURL != srv("big").WsURL {
		t.Fatalf("player room on wrong server: %s", ad.WsURL)
	}
	if ad, _ = m.Admit("c", "MAIN"); ad.WsURL != "ws://solo/ws" {
		t.Fatalf("MAIN moved: %s", ad.WsURL)
	}
}

func TestServerCannotClaimPlayerRoomsOrStealLiveOfficialWorlds(t *testing.T) {
	m, _ := newMgr(t, Config{})
	m.Heartbeat(srv("g1"), nil)
	r, _ := m.Create("u1", "Ann", CreateParams{Name: "Player room"})
	evil := ServerInfo{ID: "evil", Name: "evil", WsURL: "ws://evil/ws", Fixed: []string{r.Code, "MAIN"}}
	m.Heartbeat(srv("g1"), []Occupancy{{Code: "MAIN", Players: nil}}) // g1 holds MAIN
	m.Heartbeat(evil, nil)
	if got := m.rooms[r.Code].ServerID; got != "g1" {
		t.Fatalf("a server claimed a player's room: %s", got)
	}
	if got := m.rooms["MAIN"].ServerID; got != "g1" {
		t.Fatalf("a server stole a live official world: %s", got)
	}
}

func TestOfficialConfigValidation(t *testing.T) {
	if _, err := New(Config{Official: []OfficialWorld{{Code: "a", Name: "ok name", Capacity: 4}, {Code: "A", Name: "dup", Capacity: 4}}}); err == nil {
		t.Fatal("duplicate official code accepted")
	}
	if _, err := New(Config{Official: []OfficialWorld{{Code: "a", Name: "x", Capacity: 4}}}); err == nil {
		t.Fatal("bad official name accepted")
	}
}
