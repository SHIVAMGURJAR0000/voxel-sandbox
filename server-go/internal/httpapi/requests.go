package httpapi

import (
	"net/http"
	"strings"
	"time"

	"voxelhub/internal/auth"
	"voxelhub/internal/requests"
	"voxelhub/internal/store"
)

// Feature requests (see package requests for the rules).

type requestJSON struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	Status    string    `json:"status"`
	Price     int       `json:"price"`
	Username  string    `json:"username,omitempty"`
	Unread    bool      `json:"unread"`
	Mine      bool      `json:"mine"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type messageJSON struct {
	FromAdmin bool      `json:"fromAdmin"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"createdAt"`
}

// view is a request as this caller sees it; asAdmin picks whose "unread" it is.
func view(r store.Request, who requests.Caller, asAdmin bool) requestJSON {
	out := requestJSON{ID: r.ID, Title: r.Title, Status: r.Status, Price: r.Price,
		Mine: r.UserID == who.ID, Unread: r.UnreadUser, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt}
	if asAdmin {
		out.Username, out.Unread = r.Username, r.UnreadAdmin
	}
	return out
}

func views(list []store.Request, who requests.Caller, asAdmin bool) []requestJSON {
	out := make([]requestJSON, 0, len(list))
	for _, r := range list {
		out = append(out, view(r, who, asAdmin))
	}
	return out
}

// caller looks the account up, so that admin rights follow the username in the
// server's configuration and are never something a client can claim.
func (s *Server) caller(next func(http.ResponseWriter, *http.Request, requests.Caller)) http.HandlerFunc {
	return s.authed(func(w http.ResponseWriter, r *http.Request, c auth.Claims) {
		u, err := s.accounts.User(r.Context(), c.Sub)
		if err != nil {
			writeErr(w, err)
			return
		}
		admin := false
		for _, name := range s.cfg.Admins {
			if name != "" && strings.EqualFold(strings.TrimSpace(name), u.Username) {
				admin = true
			}
		}
		next(w, r, requests.Caller{ID: u.ID, Admin: admin})
	})
}

func (s *Server) requestRoutes(mux *http.ServeMux) {
	svc := s.cfg.Requests

	mux.HandleFunc("GET /api/requests", s.caller(func(w http.ResponseWriter, r *http.Request, who requests.Caller) {
		list, err := svc.Mine(r.Context(), who)
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"requests": views(list, who, false), "admin": who.Admin})
	}))

	mux.HandleFunc("GET /api/requests/unread", s.caller(func(w http.ResponseWriter, r *http.Request, who requests.Caller) {
		n, err := svc.Unread(r.Context(), who)
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"count": n, "admin": who.Admin})
	}))

	mux.HandleFunc("POST /api/requests", s.caller(func(w http.ResponseWriter, r *http.Request, who requests.Caller) {
		var in struct {
			Title   string `json:"title"`
			Details string `json:"details"`
		}
		if !decode(w, r, &in) || !s.allow(w, s.limRequest, who.ID) {
			return
		}
		req, err := svc.Create(r.Context(), who, in.Title, in.Details)
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusCreated, view(req, who, false))
	}))

	// An admin sees the conversation of any request, a player only their own.
	mux.HandleFunc("GET /api/requests/{id}", s.caller(func(w http.ResponseWriter, r *http.Request, who requests.Caller) {
		req, msgs, err := svc.Open(r.Context(), who, r.PathValue("id"))
		if err != nil {
			writeErr(w, err)
			return
		}
		out := make([]messageJSON, 0, len(msgs))
		for _, m := range msgs {
			out = append(out, messageJSON{FromAdmin: m.FromAdmin, Body: m.Body, CreatedAt: m.CreatedAt})
		}
		writeJSON(w, http.StatusOK, map[string]any{"request": view(req, who, who.Admin), "messages": out, "admin": who.Admin})
	}))

	reply := func(w http.ResponseWriter, who requests.Caller, req store.Request, err error) {
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, view(req, who, who.Admin))
	}

	mux.HandleFunc("POST /api/requests/{id}/messages", s.caller(func(w http.ResponseWriter, r *http.Request, who requests.Caller) {
		var in struct {
			Text string `json:"text"`
		}
		if !decode(w, r, &in) || !s.allow(w, s.limMessage, who.ID) {
			return
		}
		req, err := svc.Say(r.Context(), who, r.PathValue("id"), in.Text)
		reply(w, who, req, err)
	}))

	mux.HandleFunc("POST /api/requests/{id}/accept", s.caller(func(w http.ResponseWriter, r *http.Request, who requests.Caller) {
		var in struct {
			Price int `json:"price"`
		}
		if !decode(w, r, &in) {
			return
		}
		req, err := svc.Answer(r.Context(), who, r.PathValue("id"), true, in.Price)
		reply(w, who, req, err)
	}))

	mux.HandleFunc("POST /api/requests/{id}/decline", s.caller(func(w http.ResponseWriter, r *http.Request, who requests.Caller) {
		req, err := svc.Answer(r.Context(), who, r.PathValue("id"), false, 0)
		reply(w, who, req, err)
	}))

	mux.HandleFunc("GET /api/admin/requests", s.caller(func(w http.ResponseWriter, r *http.Request, who requests.Caller) {
		list, err := svc.All(r.Context(), who)
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"requests": views(list, who, true)})
	}))

	mux.HandleFunc("POST /api/admin/requests/{id}/quote", s.caller(func(w http.ResponseWriter, r *http.Request, who requests.Caller) {
		var in struct {
			Text  string `json:"text"`
			Price int    `json:"price"`
		}
		if !decode(w, r, &in) {
			return
		}
		req, err := svc.Quote(r.Context(), who, r.PathValue("id"), in.Text, in.Price)
		reply(w, who, req, err)
	}))

	mux.HandleFunc("POST /api/admin/requests/{id}/status", s.caller(func(w http.ResponseWriter, r *http.Request, who requests.Caller) {
		var in struct {
			Status string `json:"status"`
		}
		if !decode(w, r, &in) {
			return
		}
		req, err := svc.SetStatus(r.Context(), who, r.PathValue("id"), in.Status)
		reply(w, who, req, err)
	}))
}
