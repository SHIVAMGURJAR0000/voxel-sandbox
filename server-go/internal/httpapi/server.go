// Package httpapi is the hub's JSON HTTP API.
package httpapi

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"regexp"
	"strings"
	"time"

	"voxelhub/internal/accounts"
	"voxelhub/internal/apperr"
	"voxelhub/internal/auth"
	"voxelhub/internal/limit"
	"voxelhub/internal/requests"
	"voxelhub/internal/rooms"
)

const (
	maxBody   = 16 << 10 // 16 KiB is far more than any request here needs
	ticketTTL = 60 * time.Second
)

// Errors specific to the HTTP layer.
var (
	errUnauthorized = apperr.New(http.StatusUnauthorized, "unauthorized", "Please log in.")
	errTooMany      = apperr.New(http.StatusTooManyRequests, "rate_limited", "Too many attempts. Please wait a moment and try again.")
	errBadRequest   = apperr.New(http.StatusBadRequest, "bad_request", "Invalid request.")
	errBadServer    = apperr.New(http.StatusBadRequest, "bad_server", "Invalid game server heartbeat.")
)

// Config configures the HTTP layer.
type Config struct {
	ServerSecret   string            // shared secret game servers send with heartbeats
	AllowedOrigins []string          // CORS allow-list; "*" allows any origin (tokens travel in headers, not cookies)
	TrustProxy     bool              // take the client IP from X-Forwarded-For (only behind your own reverse proxy)
	Requests       *requests.Service // feature requests; nil leaves those routes out
	Admins         []string          // usernames that may answer requests
}

// Server is the hub API.
type Server struct {
	cfg      Config
	accounts *accounts.Service
	rooms    *rooms.Manager
	signer   *auth.Signer

	limRegister *limit.Limiter // per IP
	limLoginIP  *limit.Limiter // per IP
	limLoginUsr *limit.Limiter // per username: stops one account being guessed from many IPs
	limRefresh  *limit.Limiter // per IP
	limJoin     *limit.Limiter // per user: also slows brute-forcing private room codes
	limCreate   *limit.Limiter // per user
	limRequest  *limit.Limiter // per user: new feature requests
	limMessage  *limit.Limiter // per user: messages about them
	now         func() time.Time
}

func New(cfg Config, acc *accounts.Service, rm *rooms.Manager, signer *auth.Signer) *Server {
	return &Server{
		cfg: cfg, accounts: acc, rooms: rm, signer: signer, now: time.Now,
		limRegister: limit.New(10, 5),
		limLoginIP:  limit.New(30, 10),
		limLoginUsr: limit.New(10, 5),
		limRefresh:  limit.New(60, 20),
		limJoin:     limit.New(60, 20),
		limCreate:   limit.New(10, 5),
		limRequest:  limit.New(2, 5),
		limMessage:  limit.New(20, 10),
	}
}

// Handler returns the routed, wrapped handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]bool{"ok": true}) })
	mux.HandleFunc("GET /.well-known/jwks.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "public, max-age=300")
		writeJSON(w, 200, s.signer.JWKS())
	})

	mux.HandleFunc("POST /api/auth/register", s.handleRegister)
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/auth/refresh", s.handleRefresh)
	mux.HandleFunc("POST /api/auth/logout", s.handleLogout)

	mux.HandleFunc("GET /api/me", s.authed(s.handleMe))
	mux.HandleFunc("PUT /api/me/profile", s.authed(s.handleProfile))

	mux.HandleFunc("GET /api/rooms", s.authed(s.handleListRooms))
	mux.HandleFunc("POST /api/rooms", s.authed(s.handleCreateRoom))
	mux.HandleFunc("GET /api/rooms/{code}", s.authed(s.handleGetRoom))
	mux.HandleFunc("DELETE /api/rooms/{code}", s.authed(s.handleDeleteRoom))
	mux.HandleFunc("POST /api/rooms/{code}/join", s.authed(s.handleJoin))
	mux.HandleFunc("POST /api/rooms/{code}/bans", s.authed(s.handleBan))
	mux.HandleFunc("DELETE /api/rooms/{code}/bans/{userId}", s.authed(s.handleUnban))

	mux.HandleFunc("POST /api/servers/heartbeat", s.handleHeartbeat)
	if s.cfg.Requests != nil {
		s.requestRoutes(mux)
	}

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		writeErr(w, apperr.New(http.StatusNotFound, "not_found", "Not found."))
	})
	return s.logging(s.cors(s.secure(mux)))
}

// ---- middleware ----

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(c int) { w.status = c; w.ResponseWriter.WriteHeader(c) }

// logging records one line per request. It logs the route pattern, never the
// URL: private room codes are invite secrets and must not end up in logs.
func (s *Server) logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: 200}
		next.ServeHTTP(sw, r)
		slog.Info("request", "method", r.Method, "route", r.Pattern, "status", sw.status, "ms", time.Since(start).Milliseconds())
	})
}

func (s *Server) secure(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) originAllowed(origin string) bool {
	for _, o := range s.cfg.AllowedOrigins {
		if o == "*" || o == origin {
			return true
		}
	}
	return false
}

func (s *Server) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if origin := r.Header.Get("Origin"); origin != "" && s.originAllowed(origin) {
			h := w.Header()
			h.Set("Access-Control-Allow-Origin", origin)
			h.Add("Vary", "Origin")
			if r.Method == http.MethodOptions {
				h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
				h.Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
				h.Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

type authedHandler func(w http.ResponseWriter, r *http.Request, c auth.Claims)

func (s *Server) authed(next authedHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		h := r.Header.Get("Authorization")
		tok, ok := strings.CutPrefix(h, "Bearer ")
		if !ok {
			writeErr(w, errUnauthorized)
			return
		}
		claims, err := s.accounts.VerifyAccess(tok)
		if err != nil {
			writeErr(w, errUnauthorized)
			return
		}
		next(w, r, claims)
	}
}

// ---- helpers ----

func (s *Server) clientIP(r *http.Request) string {
	if s.cfg.TrustProxy {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			parts := strings.Split(xff, ",")
			// The last entry is the one our own proxy appended; earlier ones are client-supplied.
			return strings.TrimSpace(parts[len(parts)-1])
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func (s *Server) allow(w http.ResponseWriter, l *limit.Limiter, key string) bool {
	ok, retry := l.Allow(key)
	if ok {
		return true
	}
	secs := int(retry.Seconds()) + 1
	w.Header().Set("Retry-After", itoa(secs))
	writeErr(w, errTooMany)
	return false
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(v); err != nil {
		writeErr(w, errBadRequest)
		return false
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) { // trailing data
		writeErr(w, errBadRequest)
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, err error) {
	if e, ok := apperr.As(err); ok {
		writeJSON(w, e.Status, map[string]string{"error": e.Message, "code": e.Code})
		return
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Request cancelled.", "code": "cancelled"})
		return
	}
	slog.Error("internal error", "err", err)
	writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Something went wrong. Please try again.", "code": "internal"})
}

// ---- auth handlers ----

type credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	if !s.allow(w, s.limRegister, s.clientIP(r)) {
		return
	}
	var in credentials
	if !decode(w, r, &in) {
		return
	}
	sess, err := s.accounts.Register(r.Context(), in.Username, in.Password)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, sess)
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if !s.allow(w, s.limLoginIP, s.clientIP(r)) {
		return
	}
	var in credentials
	if !decode(w, r, &in) {
		return
	}
	if !s.allow(w, s.limLoginUsr, strings.ToLower(in.Username)) {
		return
	}
	sess, err := s.accounts.Login(r.Context(), in.Username, in.Password)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sess)
}

type refreshBody struct {
	RefreshToken string `json:"refreshToken"`
}

func (s *Server) handleRefresh(w http.ResponseWriter, r *http.Request) {
	if !s.allow(w, s.limRefresh, s.clientIP(r)) {
		return
	}
	var in refreshBody
	if !decode(w, r, &in) {
		return
	}
	sess, err := s.accounts.Refresh(r.Context(), in.RefreshToken)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sess)
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if !s.allow(w, s.limRefresh, s.clientIP(r)) {
		return
	}
	var in refreshBody
	if !decode(w, r, &in) {
		return
	}
	if err := s.accounts.Logout(r.Context(), in.RefreshToken); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request, c auth.Claims) {
	u, err := s.accounts.User(r.Context(), c.Sub)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

func (s *Server) handleProfile(w http.ResponseWriter, r *http.Request, c auth.Claims) {
	var in accounts.ProfileInput
	if !decode(w, r, &in) {
		return
	}
	u, err := s.accounts.UpdateProfile(r.Context(), c.Sub, in)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

// ---- room handlers ----

// roomJSON is a room as the lobby sees it, plus whether the caller owns it.
type roomJSON struct {
	rooms.View
	Mine bool `json:"mine"`
}

func mine(v rooms.View, userID string) roomJSON {
	return roomJSON{View: v, Mine: v.OwnerID != "" && v.OwnerID == userID}
}

func (s *Server) handleListRooms(w http.ResponseWriter, r *http.Request, c auth.Claims) {
	views := s.rooms.List(c.Sub)
	out := make([]roomJSON, 0, len(views))
	for _, v := range views {
		out = append(out, mine(v, c.Sub))
	}
	writeJSON(w, http.StatusOK, map[string]any{"rooms": out})
}

type createRoomBody struct {
	Name       string           `json:"name"`
	Visibility rooms.Visibility `json:"visibility"`
	Capacity   int              `json:"capacity"`
}

func (s *Server) handleCreateRoom(w http.ResponseWriter, r *http.Request, c auth.Claims) {
	if !s.allow(w, s.limCreate, c.Sub) {
		return
	}
	var in createRoomBody
	if !decode(w, r, &in) {
		return
	}
	u, err := s.accounts.User(r.Context(), c.Sub)
	if err != nil {
		writeErr(w, err)
		return
	}
	v, err := s.rooms.Create(u.ID, u.Profile.DisplayName, rooms.CreateParams{Name: in.Name, Visibility: in.Visibility, Capacity: in.Capacity})
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, mine(v, c.Sub))
}

func (s *Server) handleGetRoom(w http.ResponseWriter, r *http.Request, c auth.Claims) {
	v, err := s.rooms.Get(r.PathValue("code"))
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, mine(v, c.Sub))
}

func (s *Server) handleDeleteRoom(w http.ResponseWriter, r *http.Request, c auth.Claims) {
	if err := s.rooms.Delete(c.Sub, r.PathValue("code")); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleJoin checks the player may enter, holds a seat, and returns a short
// single-purpose ticket for the game server plus the address to connect to.
func (s *Server) handleJoin(w http.ResponseWriter, r *http.Request, c auth.Claims) {
	if !s.allow(w, s.limJoin, c.Sub) {
		return
	}
	u, err := s.accounts.User(r.Context(), c.Sub)
	if err != nil {
		writeErr(w, err)
		return
	}
	adm, err := s.rooms.Admit(u.ID, r.PathValue("code"))
	if err != nil {
		writeErr(w, err)
		return
	}
	now := s.now()
	ticket, err := s.signer.Sign(auth.Claims{
		Sub: u.ID, Aud: auth.AudGame, Jti: auth.NewID(),
		Name: u.Profile.DisplayName, Skin: u.Profile.SkinColor, Room: adm.Room.Code, Srv: adm.ServerID,
		Iat: now.Unix(), Exp: now.Add(ticketTTL).Unix(),
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ticket": ticket, "wsUrl": adm.WsURL, "expiresIn": int(ticketTTL.Seconds()), "room": adm.Room,
	})
}

type banBody struct {
	UserID string `json:"userId"`
}

func (s *Server) handleBan(w http.ResponseWriter, r *http.Request, c auth.Claims) {
	var in banBody
	if !decode(w, r, &in) {
		return
	}
	if err := s.rooms.Ban(c.Sub, r.PathValue("code"), in.UserID); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleUnban(w http.ResponseWriter, r *http.Request, c auth.Claims) {
	if err := s.rooms.Unban(c.Sub, r.PathValue("code"), r.PathValue("userId")); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- game server heartbeat ----

var serverIDRE = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)

type heartbeatBody struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	WsURL string `json:"wsUrl"`
	// MaxRooms: 0 = the hub may place any number of rooms here; a one-world-per-process server sends 1.
	MaxRooms   int      `json:"maxRooms"`
	FixedRooms []string `json:"fixedRooms"`
	Rooms      []struct {
		Code    string   `json:"code"`
		Players []string `json:"players"`
	} `json:"rooms"`
}

func (s *Server) handleHeartbeat(w http.ResponseWriter, r *http.Request) {
	tok, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if s.cfg.ServerSecret == "" || subtle.ConstantTimeCompare([]byte(tok), []byte(s.cfg.ServerSecret)) != 1 {
		writeErr(w, errUnauthorized)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20) // a busy server reports many rooms
	var in heartbeatBody
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, errBadRequest)
		return
	}
	if !serverIDRE.MatchString(in.ID) || len(in.Name) > 64 || len(in.WsURL) > 256 ||
		!(strings.HasPrefix(in.WsURL, "ws://") || strings.HasPrefix(in.WsURL, "wss://")) || len(in.Rooms) > 5000 ||
		in.MaxRooms < 0 || in.MaxRooms > 100000 || len(in.FixedRooms) > 64 {
		writeErr(w, errBadServer)
		return
	}
	for _, c := range in.FixedRooms {
		if len(c) == 0 || len(c) > 16 {
			writeErr(w, errBadServer)
			return
		}
	}
	occ := make([]rooms.Occupancy, 0, len(in.Rooms))
	for _, rm := range in.Rooms {
		if len(rm.Code) > 16 || len(rm.Players) > 64 {
			writeErr(w, errBadServer)
			return
		}
		occ = append(occ, rooms.Occupancy{Code: rm.Code, Players: rm.Players})
	}
	name := in.Name
	if name == "" {
		name = in.ID
	}
	d := s.rooms.Heartbeat(rooms.ServerInfo{ID: in.ID, Name: name, WsURL: in.WsURL, MaxRooms: in.MaxRooms, Fixed: in.FixedRooms}, occ)
	if d.Close == nil {
		d.Close = []string{}
	}
	if d.Kick == nil {
		d.Kick = []rooms.Kick{}
	}
	writeJSON(w, http.StatusOK, d)
}
