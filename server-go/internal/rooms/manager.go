// Package rooms keeps track of game servers and the rooms on them: official
// always-on worlds and player-created rooms (public, or private and joined
// with the room's code). It holds everything in memory; game servers report
// who is actually inside via heartbeats, and the hub decides who may enter.
package rooms

import (
	"crypto/rand"
	"errors"
	"math/big"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"voxelhub/internal/apperr"
)

// Errors shown to clients.
var (
	ErrRoomNotFound = apperr.New(http.StatusNotFound, "room_not_found", "That room does not exist.")
	ErrRoomFull     = apperr.New(http.StatusConflict, "room_full", "That room is full.")
	ErrBanned       = apperr.New(http.StatusForbidden, "banned", "You can't join this room.")
	ErrNoServer     = apperr.New(http.StatusServiceUnavailable, "no_server", "No game server is available right now. Try again in a moment.")
	ErrRoomLimit    = apperr.New(http.StatusConflict, "room_limit", "You have reached the limit of rooms you can own. Delete one first.")
	ErrForbidden    = apperr.New(http.StatusForbidden, "forbidden", "Only the room's owner can do that.")
	ErrInvalidRoom  = apperr.New(http.StatusBadRequest, "invalid_room", "Room name must be 3-32 characters (letters, numbers, spaces, _ - . and apostrophe).")
	ErrInvalidSize  = apperr.New(http.StatusBadRequest, "invalid_capacity", "Capacity is out of range.")
	ErrBadTarget    = apperr.New(http.StatusBadRequest, "invalid_target", "You can't do that to this player.")
	ErrTooManyBans  = apperr.New(http.StatusConflict, "too_many_bans", "This room's ban list is full.")
)

type Visibility string
type Kind string

const (
	Public   Visibility = "public"
	Private  Visibility = "private"
	Official Kind       = "official"
	Player   Kind       = "player"
)

const (
	codeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789" // no I L O 0 1: easy to read out loud
	codeLen      = 6
	maxBans      = 100
)

var roomNameRE = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} _.'-]*$`)

// OfficialWorld is an always-on public room defined in the hub's config.
type OfficialWorld struct {
	Code     string // short slug, e.g. "main"
	Name     string
	Capacity int
}

// Config tunes the manager. Zero values get sensible defaults.
type Config struct {
	MaxRoomsPerOwner int           // default 3
	EmptyTTL         time.Duration // player rooms with nobody inside are deleted after this (default 10 min)
	ServerStaleAfter time.Duration // game server counts as gone without a heartbeat for this long (default 12 s)
	ReservationTTL   time.Duration // how long a handed-out join ticket holds a seat (default 60 s)
	MinCapacity      int           // default 2
	MaxCapacity      int           // default 16
	DefaultCapacity  int           // default 8
	Official         []OfficialWorld
}

// Room is the hub's record of one room. Fields after Capacity are private
// bookkeeping.
type Room struct {
	Code       string
	Name       string
	Kind       Kind
	Visibility Visibility
	OwnerID    string
	OwnerName  string
	Capacity   int
	ServerID   string
	CreatedAt  time.Time
	EmptySince time.Time

	present  map[string]struct{}  // user IDs the game server reports inside
	reserved map[string]time.Time // user ID -> when the seat hold expires
	banned   map[string]struct{}
}

// View is what the lobby shows.
type View struct {
	Code       string     `json:"code"`
	Name       string     `json:"name"`
	Kind       Kind       `json:"kind"`
	Visibility Visibility `json:"visibility"`
	OwnerName  string     `json:"ownerName,omitempty"`
	OwnerID    string     `json:"-"` // never sent; lets the API say which rooms are the caller's own
	Players    int        `json:"players"`
	Capacity   int        `json:"capacity"`
}

// ServerInfo is what a game server tells the hub about itself.
type ServerInfo struct {
	ID    string
	Name  string
	WsURL string
	// MaxRooms caps how many rooms the hub may put on this server (0 = no cap).
	// A server that runs one world per process reports 1.
	MaxRooms int
	// Fixed lists official worlds this server hosts permanently. The hub never
	// has to place them; it only learns where they are.
	Fixed []string
}

// Occupancy is one room's current players, as reported by its game server.
type Occupancy struct {
	Code    string
	Players []string // user IDs
}

// Kick tells a game server to remove a user from a room.
type Kick struct {
	Room   string `json:"room"`
	UserID string `json:"userId"`
}

// Directive is the hub's answer to a heartbeat.
type Directive struct {
	Close []string `json:"close"` // room codes the game server should shut down
	Kick  []Kick   `json:"kick"`
}

// Admission is the result of a successful Admit: who may connect where.
type Admission struct {
	Room     View
	WsURL    string
	ServerID string // the game server the room lives on; the ticket is bound to it
}

type server struct {
	info     ServerInfo
	lastSeen time.Time
	close    []string
	kick     []Kick
}

// Manager is safe for concurrent use.
type Manager struct {
	mu      sync.Mutex
	cfg     Config
	rooms   map[string]*Room
	servers map[string]*server
	now     func() time.Time
}

// New builds a Manager and registers the official worlds.
func New(cfg Config) (*Manager, error) {
	if cfg.MaxRoomsPerOwner == 0 {
		cfg.MaxRoomsPerOwner = 3
	}
	if cfg.EmptyTTL == 0 {
		cfg.EmptyTTL = 10 * time.Minute
	}
	if cfg.ServerStaleAfter == 0 {
		cfg.ServerStaleAfter = 12 * time.Second
	}
	if cfg.ReservationTTL == 0 {
		cfg.ReservationTTL = 60 * time.Second
	}
	if cfg.MinCapacity == 0 {
		cfg.MinCapacity = 2
	}
	if cfg.MaxCapacity == 0 {
		cfg.MaxCapacity = 16
	}
	if cfg.DefaultCapacity == 0 {
		cfg.DefaultCapacity = 8
	}
	m := &Manager{cfg: cfg, rooms: map[string]*Room{}, servers: map[string]*server{}, now: time.Now}
	for _, o := range cfg.Official {
		code := normCode(o.Code)
		if code == "" || !validName(o.Name) || o.Capacity < 1 {
			return nil, errors.New("rooms: bad official world " + o.Code)
		}
		if _, dup := m.rooms[code]; dup {
			return nil, errors.New("rooms: duplicate official world " + o.Code)
		}
		m.rooms[code] = newRoom(code, o.Name, Official, Public, "", "", o.Capacity, m.now())
	}
	return m, nil
}

func newRoom(code, name string, kind Kind, vis Visibility, ownerID, ownerName string, capacity int, now time.Time) *Room {
	return &Room{
		Code: code, Name: name, Kind: kind, Visibility: vis, OwnerID: ownerID, OwnerName: ownerName,
		Capacity: capacity, CreatedAt: now, EmptySince: now,
		present: map[string]struct{}{}, reserved: map[string]time.Time{}, banned: map[string]struct{}{},
	}
}

func normCode(c string) string { return strings.ToUpper(strings.TrimSpace(c)) }

func validName(n string) bool {
	c := utf8.RuneCountInString(n)
	return c >= 3 && c <= 32 && roomNameRE.MatchString(n)
}

func (m *Manager) live(s *server, now time.Time) bool {
	return s != nil && now.Sub(s.lastSeen) < m.cfg.ServerStaleAfter
}

// count is how many seats are taken: players inside plus unexpired holds for
// people who have a ticket but have not shown up yet.
func (r *Room) count(now time.Time) int {
	n := len(r.present)
	for u, exp := range r.reserved {
		if _, in := r.present[u]; !in && exp.After(now) {
			n++
		}
	}
	return n
}

func (r *Room) touch(now time.Time) {
	if r.count(now) == 0 {
		if r.EmptySince.IsZero() {
			r.EmptySince = now
		}
	} else {
		r.EmptySince = time.Time{}
	}
}

func (m *Manager) view(r *Room, now time.Time) View {
	return View{Code: r.Code, Name: r.Name, Kind: r.Kind, Visibility: r.Visibility,
		OwnerName: r.OwnerName, OwnerID: r.OwnerID, Players: r.count(now), Capacity: r.Capacity}
}

// pickServer chooses the live game server hosting the fewest rooms.
func (m *Manager) pickServer(now time.Time) *server {
	load := map[string]int{}
	for _, r := range m.rooms {
		if r.ServerID != "" {
			load[r.ServerID]++
		}
	}
	var best *server
	for _, s := range m.servers {
		if !m.live(s, now) {
			continue
		}
		if s.info.MaxRooms > 0 && load[s.info.ID] >= s.info.MaxRooms {
			continue
		}
		if best == nil || load[s.info.ID] < load[best.info.ID] || (load[s.info.ID] == load[best.info.ID] && s.info.ID < best.info.ID) {
			best = s
		}
	}
	return best
}

// serverFor returns the game server for a room, moving the room to another
// live server if its old one has gone away (the world is not persisted yet, so
// the room starts empty and fresh there).
func (m *Manager) serverFor(r *Room, now time.Time) (*server, error) {
	if s := m.servers[r.ServerID]; r.ServerID != "" && m.live(s, now) {
		return s, nil
	}
	s := m.pickServer(now)
	if s == nil {
		return nil, ErrNoServer
	}
	r.ServerID = s.info.ID
	r.present = map[string]struct{}{}
	return s, nil
}

func randomCode() string {
	max := big.NewInt(int64(len(codeAlphabet)))
	b := make([]byte, codeLen)
	for i := range b {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			panic("rooms: system random source failed: " + err.Error())
		}
		b[i] = codeAlphabet[n.Int64()]
	}
	return string(b)
}

// CreateParams is the create-room form.
type CreateParams struct {
	Name       string
	Visibility Visibility
	Capacity   int // 0 = default
}

// Create makes a player room owned by ownerID.
func (m *Manager) Create(ownerID, ownerName string, p CreateParams) (View, error) {
	name := strings.TrimSpace(p.Name)
	if !validName(name) {
		return View{}, ErrInvalidRoom
	}
	vis := p.Visibility
	if vis == "" {
		vis = Public
	}
	if vis != Public && vis != Private {
		return View{}, ErrInvalidRoom
	}
	capacity := p.Capacity
	if capacity == 0 {
		capacity = m.cfg.DefaultCapacity
	}
	if capacity < m.cfg.MinCapacity || capacity > m.cfg.MaxCapacity {
		return View{}, ErrInvalidSize
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	owned := 0
	for _, r := range m.rooms {
		if r.Kind == Player && r.OwnerID == ownerID {
			owned++
		}
	}
	if owned >= m.cfg.MaxRoomsPerOwner {
		return View{}, ErrRoomLimit
	}
	srv := m.pickServer(now)
	if srv == nil {
		return View{}, ErrNoServer
	}
	var code string
	for {
		code = randomCode()
		if _, taken := m.rooms[code]; !taken {
			break
		}
	}
	r := newRoom(code, name, Player, vis, ownerID, ownerName, capacity, now)
	r.ServerID = srv.info.ID
	m.rooms[code] = r
	return m.view(r, now), nil
}

// Get returns one room by code. Private rooms are visible to anyone who knows
// the code, which is the point of the code.
func (m *Manager) Get(code string) (View, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.rooms[normCode(code)]
	if r == nil {
		return View{}, ErrRoomNotFound
	}
	return m.view(r, m.now()), nil
}

// List returns the rooms for the lobby: official worlds first, then public
// player rooms with the most players first. Private rooms never appear, except
// the caller's own (so an owner can find their room again).
func (m *Manager) List(forUser string) []View {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	out := make([]View, 0, len(m.rooms))
	for _, r := range m.rooms {
		if r.Visibility == Public || (forUser != "" && r.OwnerID == forUser) {
			out = append(out, m.view(r, now))
		}
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Kind != b.Kind {
			return a.Kind == Official
		}
		if a.Players != b.Players {
			return a.Players > b.Players
		}
		if a.Name != b.Name {
			return a.Name < b.Name
		}
		return a.Code < b.Code
	})
	return out
}

// Admit checks that userID may enter the room and holds a seat for them until
// the join ticket expires. The caller signs the ticket.
func (m *Manager) Admit(userID, code string) (Admission, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	r := m.rooms[normCode(code)]
	if r == nil {
		return Admission{}, ErrRoomNotFound
	}
	if _, banned := r.banned[userID]; banned {
		return Admission{}, ErrBanned
	}
	srv, err := m.serverFor(r, now)
	if err != nil {
		return Admission{}, err
	}
	_, inside := r.present[userID]
	exp, held := r.reserved[userID]
	alreadyHasSeat := inside || (held && exp.After(now))
	if !alreadyHasSeat && r.count(now) >= r.Capacity {
		return Admission{}, ErrRoomFull
	}
	r.reserved[userID] = now.Add(m.cfg.ReservationTTL)
	r.EmptySince = time.Time{}
	return Admission{Room: m.view(r, now), WsURL: srv.info.WsURL, ServerID: srv.info.ID}, nil
}

// Delete removes a player room. Only its owner may.
func (m *Manager) Delete(ownerID, code string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	c := normCode(code)
	r := m.rooms[c]
	if r == nil {
		return ErrRoomNotFound
	}
	if r.Kind != Player || r.OwnerID != ownerID {
		return ErrForbidden
	}
	m.removeLocked(r)
	return nil
}

func (m *Manager) removeLocked(r *Room) {
	delete(m.rooms, r.Code)
	if s := m.servers[r.ServerID]; s != nil {
		s.close = append(s.close, r.Code)
	}
}

// Ban stops userID entering the room and removes them if they are inside.
func (m *Manager) Ban(ownerID, code, targetID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.rooms[normCode(code)]
	if r == nil {
		return ErrRoomNotFound
	}
	if r.Kind != Player || r.OwnerID != ownerID {
		return ErrForbidden
	}
	if targetID == "" || targetID == ownerID {
		return ErrBadTarget
	}
	if _, already := r.banned[targetID]; !already && len(r.banned) >= maxBans {
		return ErrTooManyBans
	}
	r.banned[targetID] = struct{}{}
	delete(r.reserved, targetID)
	if s := m.servers[r.ServerID]; s != nil {
		s.kick = append(s.kick, Kick{Room: r.Code, UserID: targetID})
	}
	return nil
}

// Unban lifts a ban.
func (m *Manager) Unban(ownerID, code, targetID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.rooms[normCode(code)]
	if r == nil {
		return ErrRoomNotFound
	}
	if r.Kind != Player || r.OwnerID != ownerID {
		return ErrForbidden
	}
	delete(r.banned, targetID)
	return nil
}

// Heartbeat records a game server's liveness and who is in each room, and
// returns anything the server has to act on. A room the hub does not know (or
// assigned to another server) is told to close.
func (m *Manager) Heartbeat(info ServerInfo, occ []Occupancy) Directive {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	s := m.servers[info.ID]
	if s == nil {
		s = &server{}
		m.servers[info.ID] = s
	}
	s.info, s.lastSeen = info, now

	// A server may claim official worlds that are unassigned or whose previous
	// server is gone. It can never claim a player's room.
	for _, code := range info.Fixed {
		if r := m.rooms[normCode(code)]; r != nil && r.Kind == Official &&
			(r.ServerID == "" || (r.ServerID != info.ID && !m.live(m.servers[r.ServerID], now))) {
			r.ServerID = info.ID
			r.present = map[string]struct{}{}
		}
	}

	reported := map[string]struct{}{}
	var d Directive
	for _, o := range occ {
		code := normCode(o.Code)
		r := m.rooms[code]
		if r != nil && r.ServerID == "" {
			r.ServerID = info.ID // e.g. an official world this server kept running across a hub restart
		}
		if r == nil || r.ServerID != info.ID {
			d.Close = append(d.Close, o.Code)
			continue
		}
		reported[code] = struct{}{}
		r.present = make(map[string]struct{}, len(o.Players))
		for _, u := range o.Players {
			r.present[u] = struct{}{}
			delete(r.reserved, u) // they arrived; the seat is now a real one
		}
		r.touch(now)
	}
	// Rooms assigned here that the server did not report have nobody inside.
	for code, r := range m.rooms {
		if r.ServerID == info.ID {
			if _, ok := reported[code]; !ok {
				r.present = map[string]struct{}{}
				r.touch(now)
			}
		}
	}
	d.Close = append(d.Close, s.close...)
	d.Kick = append(d.Kick, s.kick...)
	s.close, s.kick = nil, nil
	return d
}

// Sweep deletes player rooms that have been empty too long, drops long-dead
// servers and expired seat holds. Call it every few seconds.
func (m *Manager) Sweep() {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	for id, s := range m.servers {
		if now.Sub(s.lastSeen) > 10*m.cfg.ServerStaleAfter {
			delete(m.servers, id)
		}
	}
	for _, r := range m.rooms {
		for u, exp := range r.reserved {
			if !exp.After(now) {
				delete(r.reserved, u)
			}
		}
		r.touch(now)
		if r.Kind == Player && !r.EmptySince.IsZero() && now.Sub(r.EmptySince) >= m.cfg.EmptyTTL {
			m.removeLocked(r)
		}
	}
}
