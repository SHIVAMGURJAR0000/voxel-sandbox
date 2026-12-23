package httpapi

import (
	"strings"
	"testing"
)

type reqResp struct {
	ID       string `json:"id"`
	Status   string `json:"status"`
	Price    int    `json:"price"`
	Unread   bool   `json:"unread"`
	Username string `json:"username"`
}

type threadResp struct {
	Request  reqResp `json:"request"`
	Admin    bool    `json:"admin"`
	Messages []struct {
		FromAdmin bool   `json:"fromAdmin"`
		Body      string `json:"body"`
	} `json:"messages"`
}

func TestFeatureRequestFlow(t *testing.T) {
	h := newHub(t)
	boss, rahul, other := h.register("Boss"), h.register("rahul"), h.register("other")
	expect := func(what string, got, want int) {
		t.Helper()
		if got != want {
			t.Fatalf("%s: status %d, want %d", what, got, want)
		}
	}

	var made reqResp
	expect("guest", h.call("POST", "/api/requests", "", map[string]string{"title": "Battle world", "details": "powers"}, nil), 401)
	expect("short title", h.call("POST", "/api/requests", rahul.AccessToken, map[string]string{"title": "x", "details": "powers"}, nil), 400)
	expect("no details", h.call("POST", "/api/requests", rahul.AccessToken, map[string]string{"title": "Battle world", "details": "  "}, nil), 400)
	expect("too long", h.call("POST", "/api/requests", rahul.AccessToken, map[string]string{"title": "Battle world", "details": strings.Repeat("a", 1501)}, nil), 400)
	expect("create", h.call("POST", "/api/requests", rahul.AccessToken, map[string]string{"title": "Battle world", "details": "superpowers please"}, &made), 201)
	path := "/api/requests/" + made.ID
	admin := "/api/admin/requests/" + made.ID

	// Nobody else can see it or use the admin routes.
	expect("other reads", h.call("GET", path, other.AccessToken, nil, nil), 404)
	expect("other writes", h.call("POST", path+"/messages", other.AccessToken, map[string]string{"text": "hi"}, nil), 404)
	expect("player lists all", h.call("GET", "/api/admin/requests", rahul.AccessToken, nil, nil), 404)
	expect("player quotes", h.call("POST", admin+"/quote", rahul.AccessToken, map[string]any{"text": "free", "price": 1}, nil), 404)
	expect("player marks paid", h.call("POST", admin+"/status", rahul.AccessToken, map[string]string{"status": "paid"}, nil), 404)

	var all struct {
		Requests []reqResp `json:"requests"`
	}
	expect("admin lists", h.call("GET", "/api/admin/requests", boss.AccessToken, nil, &all), 200)
	if len(all.Requests) != 1 || all.Requests[0].Username != "rahul" || !all.Requests[0].Unread {
		t.Fatalf("admin list: %+v", all)
	}

	expect("accept before a price", h.call("POST", path+"/accept", rahul.AccessToken, map[string]int{"price": 0}, nil), 409)
	expect("bad price", h.call("POST", admin+"/quote", boss.AccessToken, map[string]any{"text": "ok", "price": -5}, nil), 400)
	expect("quote", h.call("POST", admin+"/quote", boss.AccessToken, map[string]any{"text": "7 days", "price": 499}, nil), 200)

	var unread struct {
		Count int  `json:"count"`
		Admin bool `json:"admin"`
	}
	expect("unread", h.call("GET", "/api/requests/unread", rahul.AccessToken, nil, &unread), 200)
	if unread.Count != 1 || unread.Admin {
		t.Fatalf("the player has a reply waiting: %+v", unread)
	}
	var th threadResp
	expect("open", h.call("GET", path, rahul.AccessToken, nil, &th), 200)
	if th.Admin || th.Request.Status != "quoted" || th.Request.Price != 499 || len(th.Messages) != 2 || !th.Messages[1].FromAdmin {
		t.Fatalf("thread: %+v", th)
	}
	h.call("GET", "/api/requests/unread", rahul.AccessToken, nil, &unread)
	if unread.Count != 0 {
		t.Fatalf("reading it clears the badge: %+v", unread)
	}

	expect("admin cannot agree for the player", h.call("POST", path+"/accept", boss.AccessToken, map[string]int{"price": 499}, nil), 404)
	expect("price changed meanwhile", h.call("POST", path+"/accept", rahul.AccessToken, map[string]int{"price": 400}, nil), 409)
	expect("paid before accepted", h.call("POST", admin+"/status", boss.AccessToken, map[string]string{"status": "paid"}, nil), 409)
	expect("accept", h.call("POST", path+"/accept", rahul.AccessToken, map[string]int{"price": 499}, nil), 200)
	expect("unknown status", h.call("POST", admin+"/status", boss.AccessToken, map[string]string{"status": "free"}, nil), 400)
	expect("paid", h.call("POST", admin+"/status", boss.AccessToken, map[string]string{"status": "paid"}, nil), 200)
	expect("price is locked once paid", h.call("POST", admin+"/quote", boss.AccessToken, map[string]any{"text": "more", "price": 999}, nil), 409)
	var done reqResp
	expect("delivered", h.call("POST", admin+"/status", boss.AccessToken, map[string]string{"status": "delivered"}, &done), 200)
	if done.Status != "delivered" || done.Price != 499 {
		t.Fatalf("end state: %+v", done)
	}
}

func TestOpenRequestLimit(t *testing.T) {
	h := newHub(t)
	u := h.register("eager")
	body := map[string]string{"title": "Another one", "details": "more"}
	for i := 0; i < 5; i++ {
		if c := h.call("POST", "/api/requests", u.AccessToken, body, nil); c != 201 {
			t.Fatalf("request %d: %d", i+1, c)
		}
	}
	// The sixth is refused (by the open-request limit or the rate limit).
	if c := h.call("POST", "/api/requests", u.AccessToken, body, nil); c != 409 && c != 429 {
		t.Fatalf("sixth: %d", c)
	}
}
