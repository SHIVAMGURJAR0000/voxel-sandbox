package httpapi

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"voxelhub/internal/accounts"
	"voxelhub/internal/auth"
	"voxelhub/internal/requests"
	"voxelhub/internal/rooms"
	"voxelhub/internal/store"
)

const testSecret = "0123456789abcdef-secret"

type testHub struct {
	t      *testing.T
	ts     *httptest.Server
	signer *auth.Signer
}

func newHub(t *testing.T) *testHub {
	t.Helper()
	h, err := auth.NewHasher(auth.PasswordParams{Memory: 64, Time: 1, Threads: 1, SaltLen: 16, KeyLen: 32}, 4)
	if err != nil {
		t.Fatal(err)
	}
	sg, _, _ := auth.LoadOrCreateSigner("", "voxelhub")
	st := store.NewMemory()
	acc := accounts.New(st, h, sg, accounts.Config{})
	rm, err := rooms.New(rooms.Config{Official: []rooms.OfficialWorld{{Code: "main", Name: "Official World", Capacity: 2}}})
	if err != nil {
		t.Fatal(err)
	}
	api := New(Config{ServerSecret: testSecret, AllowedOrigins: []string{"http://localhost:3000"},
		Requests: requests.New(st), Admins: []string{"boss"}}, acc, rm, sg)
	ts := httptest.NewServer(api.Handler())
	t.Cleanup(ts.Close)
	return &testHub{t: t, ts: ts, signer: sg}
}

// call sends a request and decodes the JSON reply into out (if non-nil).
func (h *testHub) call(method, path, bearer string, body any, out any) int {
	h.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, h.ts.URL+path, rd)
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer resp.Body.Close()
	if out != nil {
		_ = json.NewDecoder(resp.Body).Decode(out)
	}
	return resp.StatusCode
}

type sessionResp struct {
	AccessToken  string `json:"accessToken"`
	RefreshToken string `json:"refreshToken"`
	User         struct {
		ID string `json:"id"`
	} `json:"user"`
}

func (h *testHub) register(name string) sessionResp {
	h.t.Helper()
	var s sessionResp
	if c := h.call("POST", "/api/auth/register", "", map[string]string{"username": name, "password": "password-1"}, &s); c != 201 {
		h.t.Fatalf("register %s: %d", name, c)
	}
	return s
}

func (h *testHub) heartbeat(id string, rooms []map[string]any) (int, struct {
	Close []string `json:"close"`
	Kick  []any    `json:"kick"`
}) {
	var d struct {
		Close []string `json:"close"`
		Kick  []any    `json:"kick"`
	}
	c := h.call("POST", "/api/servers/heartbeat", testSecret, map[string]any{"id": id, "wsUrl": "wss://" + id + ".example/ws", "rooms": rooms}, &d)
	return c, d
}

func TestFullPlayerJourney(t *testing.T) {
	h := newHub(t)

	// Sign up, finish onboarding.
	s := h.register("Alice")
	var me struct {
		Username string `json:"username"`
		Profile  struct {
			DisplayName string `json:"displayName"`
			Onboarded   bool   `json:"onboarded"`
		} `json:"profile"`
	}
	if c := h.call("GET", "/api/me", s.AccessToken, nil, &me); c != 200 || me.Username != "Alice" || me.Profile.Onboarded {
		t.Fatalf("me before onboarding: %d %+v", c, me)
	}
	if c := h.call("PUT", "/api/me/profile", s.AccessToken, map[string]string{"displayName": "Ali", "skinColor": "#112233"}, &me); c != 200 || !me.Profile.Onboarded {
		t.Fatalf("profile: %d %+v", c, me)
	}

	// Lobby lists the official world, but joining needs a game server.
	var list struct {
		Rooms []struct {
			Code string `json:"code"`
			Kind string `json:"kind"`
		} `json:"rooms"`
	}
	if c := h.call("GET", "/api/rooms", s.AccessToken, nil, &list); c != 200 || len(list.Rooms) != 1 || list.Rooms[0].Kind != "official" {
		t.Fatalf("lobby: %d %+v", c, list)
	}
	if c := h.call("POST", "/api/rooms/MAIN/join", s.AccessToken, nil, nil); c != 503 {
		t.Fatalf("join with no game server: %d", c)
	}

	// A game server comes up; Alice creates a private room and joins it.
	if c, _ := h.heartbeat("g1", nil); c != 200 {
		t.Fatalf("heartbeat: %d", c)
	}
	var room struct {
		Code string `json:"code"`
	}
	if c := h.call("POST", "/api/rooms", s.AccessToken, map[string]any{"name": "Alice's base", "visibility": "private", "capacity": 4}, &room); c != 201 || len(room.Code) != 6 {
		t.Fatalf("create room: %d %+v", c, room)
	}
	var join struct {
		Ticket    string `json:"ticket"`
		WsURL     string `json:"wsUrl"`
		ExpiresIn int    `json:"expiresIn"`
	}
	if c := h.call("POST", "/api/rooms/"+room.Code+"/join", s.AccessToken, nil, &join); c != 200 || join.WsURL != "wss://g1.example/ws" || join.ExpiresIn != 60 {
		t.Fatalf("join: %d %+v", c, join)
	}

	// The game server verifies the ticket using only the public key from JWKS.
	var jwks struct {
		Keys []struct {
			Kid, X string
		} `json:"keys"`
	}
	if c := h.call("GET", "/.well-known/jwks.json", "", nil, &jwks); c != 200 || len(jwks.Keys) != 1 {
		t.Fatalf("jwks: %d", c)
	}
	raw, _ := base64.RawURLEncoding.DecodeString(jwks.Keys[0].X)
	v := auth.NewVerifier("voxelhub")
	v.AddKey(jwks.Keys[0].Kid, ed25519.PublicKey(raw))
	claims, err := v.Verify(join.Ticket, auth.AudGame, time.Now())
	if err != nil || claims.Sub != s.User.ID || claims.Room != room.Code || claims.Srv != "g1" || claims.Name != "Ali" || claims.Skin != "#112233" {
		t.Fatalf("ticket: %+v %v", claims, err)
	}
	if time.Unix(claims.Exp, 0).Sub(time.Unix(claims.Iat, 0)) != 60*time.Second {
		t.Fatalf("ticket lifetime: %+v", claims)
	}
	// Tokens are not interchangeable.
	if _, err := v.Verify(join.Ticket, auth.AudHub, time.Now()); err == nil {
		t.Fatal("a join ticket must not pass as an access token")
	}
	if c := h.call("GET", "/api/me", join.Ticket, nil, nil); c != 401 {
		t.Fatalf("ticket used as access token: %d", c)
	}
	if _, err := v.Verify(s.AccessToken, auth.AudGame, time.Now()); err == nil {
		t.Fatal("an access token must not pass as a join ticket")
	}

	// Game server reports Alice inside; the lobby never lists the private room.
	h.heartbeat("g1", []map[string]any{{"code": room.Code, "players": []string{s.User.ID}}})
	var got struct {
		Players int `json:"players"`
	}
	h.call("GET", "/api/rooms/"+room.Code, s.AccessToken, nil, &got)
	if got.Players != 1 {
		t.Fatalf("players: %d", got.Players)
	}
	// Someone else's lobby never lists the private room, and it is not "theirs".
	other := h.register("Zed_x")
	h.call("GET", "/api/rooms", other.AccessToken, nil, &list)
	for _, r := range list.Rooms {
		if r.Code == room.Code {
			t.Fatal("private room listed for a non-owner")
		}
	}
	var view struct {
		Mine bool `json:"mine"`
	}
	h.call("GET", "/api/rooms/"+room.Code, other.AccessToken, nil, &view)
	if view.Mine {
		t.Fatal("room flagged mine for a non-owner")
	}
	h.call("GET", "/api/rooms/"+room.Code, s.AccessToken, nil, &view)
	if !view.Mine {
		t.Fatal("owner's room not flagged mine")
	}
	// The owner does see their own private room in the lobby list.
	var ownList struct {
		Rooms []struct {
			Code string `json:"code"`
			Mine bool   `json:"mine"`
		} `json:"rooms"`
	}
	h.call("GET", "/api/rooms", s.AccessToken, nil, &ownList)
	foundOwn := false
	for _, r := range ownList.Rooms {
		if r.Code == room.Code && r.Mine {
			foundOwn = true
		}
	}
	if !foundOwn {
		t.Fatalf("owner's private room missing from their lobby: %+v", ownList)
	}

	// Another player joins by code, then the owner bans them.
	b := h.register("Bobby")
	if c := h.call("POST", "/api/rooms/"+room.Code+"/join", b.AccessToken, nil, nil); c != 200 {
		t.Fatalf("bob join: %d", c)
	}
	if c := h.call("POST", "/api/rooms/"+room.Code+"/bans", b.AccessToken, map[string]string{"userId": s.User.ID}, nil); c != 403 {
		t.Fatalf("non-owner ban: %d", c)
	}
	if c := h.call("POST", "/api/rooms/"+room.Code+"/bans", s.AccessToken, map[string]string{"userId": b.User.ID}, nil); c != 204 {
		t.Fatalf("owner ban: %d", c)
	}
	if c := h.call("POST", "/api/rooms/"+room.Code+"/join", b.AccessToken, nil, nil); c != 403 {
		t.Fatalf("banned join: %d", c)
	}
	_, d := h.heartbeat("g1", nil)
	if len(d.Kick) != 1 {
		t.Fatalf("kick not delivered to game server: %+v", d)
	}
	if c := h.call("DELETE", "/api/rooms/"+room.Code, b.AccessToken, nil, nil); c != 403 {
		t.Fatalf("non-owner delete: %d", c)
	}
	if c := h.call("DELETE", "/api/rooms/"+room.Code, s.AccessToken, nil, nil); c != 204 {
		t.Fatalf("owner delete: %d", c)
	}
	if c := h.call("GET", "/api/rooms/"+room.Code, s.AccessToken, nil, nil); c != 404 {
		t.Fatalf("deleted room: %d", c)
	}
}

func TestSessionLifecycle(t *testing.T) {
	h := newHub(t)
	s := h.register("Carol")

	var s2 sessionResp
	if c := h.call("POST", "/api/auth/refresh", "", map[string]string{"refreshToken": s.RefreshToken}, &s2); c != 200 || s2.RefreshToken == s.RefreshToken {
		t.Fatalf("refresh: %d", c)
	}
	var e struct{ Code string }
	if c := h.call("POST", "/api/auth/refresh", "", map[string]string{"refreshToken": s.RefreshToken}, &e); c != 401 || e.Code != "invalid_refresh" {
		t.Fatalf("replayed refresh: %d %+v", c, e)
	}
	// Reuse revoked the family, so the newest token is dead too.
	if c := h.call("POST", "/api/auth/refresh", "", map[string]string{"refreshToken": s2.RefreshToken}, nil); c != 401 {
		t.Fatalf("family should be revoked: %d", c)
	}
	var s3 sessionResp
	h.call("POST", "/api/auth/login", "", map[string]string{"username": "carol", "password": "password-1"}, &s3)
	if c := h.call("POST", "/api/auth/logout", "", map[string]string{"refreshToken": s3.RefreshToken}, nil); c != 204 {
		t.Fatalf("logout: %d", c)
	}
	if c := h.call("POST", "/api/auth/refresh", "", map[string]string{"refreshToken": s3.RefreshToken}, nil); c != 401 {
		t.Fatalf("refresh after logout: %d", c)
	}
}

func TestAuthErrors(t *testing.T) {
	h := newHub(t)
	h.register("Dana")
	for _, tc := range []struct {
		name   string
		bearer string
	}{{"no token", ""}, {"junk token", "abc.def.ghi"}} {
		if c := h.call("GET", "/api/rooms", tc.bearer, nil, nil); c != 401 {
			t.Errorf("%s: %d", tc.name, c)
		}
	}
	var e struct{ Code string }
	if c := h.call("POST", "/api/auth/login", "", map[string]string{"username": "dana", "password": "nope-nope"}, &e); c != 401 || e.Code != "bad_credentials" {
		t.Errorf("wrong password: %d %+v", c, e)
	}
	if c := h.call("POST", "/api/auth/login", "", map[string]string{"username": "ghost", "password": "nope-nope"}, &e); c != 401 || e.Code != "bad_credentials" {
		t.Errorf("unknown user: %d %+v", c, e)
	}
	if c := h.call("POST", "/api/auth/register", "", map[string]string{"username": "dana", "password": "password-1"}, &e); c != 409 {
		t.Errorf("duplicate: %d", c)
	}
	if c := h.call("POST", "/api/auth/register", "", map[string]string{"username": "x", "password": "password-1"}, &e); c != 400 || e.Code != "invalid_username" {
		t.Errorf("bad username: %d %+v", c, e)
	}
	// Malformed and oversized bodies.
	req, _ := http.NewRequest("POST", h.ts.URL+"/api/auth/login", strings.NewReader("{not json"))
	resp, _ := http.DefaultClient.Do(req)
	if resp.StatusCode != 400 {
		t.Errorf("malformed body: %d", resp.StatusCode)
	}
	big := `{"username":"` + strings.Repeat("a", 20000) + `","password":"x"}`
	req, _ = http.NewRequest("POST", h.ts.URL+"/api/auth/login", strings.NewReader(big))
	resp, _ = http.DefaultClient.Do(req)
	if resp.StatusCode != 400 {
		t.Errorf("oversized body: %d", resp.StatusCode)
	}
}

func TestLoginRateLimitPerUsername(t *testing.T) {
	h := newHub(t)
	h.register("Erin_t")
	limited := 0
	for i := 0; i < 8; i++ {
		var e struct{ Code string }
		c := h.call("POST", "/api/auth/login", "", map[string]string{"username": "erin_t", "password": "wrong-pass"}, &e)
		if c == 429 {
			limited++
			if e.Code != "rate_limited" {
				t.Fatalf("429 body: %+v", e)
			}
		}
	}
	if limited == 0 {
		t.Fatal("guessing one account's password was never throttled")
	}
	// The right password is also held back while throttled; that is the cost of
	// protecting the account.
}

func TestHeartbeatRequiresSecret(t *testing.T) {
	h := newHub(t)
	body := map[string]any{"id": "g1", "wsUrl": "wss://x/ws"}
	for _, tok := range []string{"", "wrong", testSecret + "x"} {
		if c := h.call("POST", "/api/servers/heartbeat", tok, body, nil); c != 401 {
			t.Errorf("token %q: %d", tok, c)
		}
	}
	// A player's access token is not a server secret.
	s := h.register("Fred_t")
	if c := h.call("POST", "/api/servers/heartbeat", s.AccessToken, body, nil); c != 401 {
		t.Errorf("player token as server secret: %d", c)
	}
	for _, bad := range []map[string]any{
		{"id": "has space", "wsUrl": "wss://x/ws"},
		{"id": "g1", "wsUrl": "http://x/ws"},
		{"id": "g1", "wsUrl": ""},
	} {
		if c := h.call("POST", "/api/servers/heartbeat", testSecret, bad, nil); c != 400 {
			t.Errorf("bad heartbeat %v: %d", bad, c)
		}
	}
	if c := h.call("POST", "/api/servers/heartbeat", testSecret, body, nil); c != 200 {
		t.Errorf("good heartbeat: %d", c)
	}
}

func TestCORS(t *testing.T) {
	h := newHub(t)
	do := func(method, origin string) *http.Response {
		req, _ := http.NewRequest(method, h.ts.URL+"/api/rooms", nil)
		req.Header.Set("Origin", origin)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}
	if r := do("OPTIONS", "http://localhost:3000"); r.StatusCode != 204 || r.Header.Get("Access-Control-Allow-Origin") != "http://localhost:3000" ||
		!strings.Contains(r.Header.Get("Access-Control-Allow-Headers"), "Authorization") {
		t.Errorf("allowed preflight: %d %v", r.StatusCode, r.Header)
	}
	if r := do("OPTIONS", "https://evil.example"); r.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("disallowed origin got CORS headers: %v", r.Header)
	}
	if r := do("GET", "https://evil.example"); r.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("disallowed origin got CORS headers on GET")
	}
}
