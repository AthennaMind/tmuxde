package main

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"tmuxde/internal/config"
	"tmuxde/internal/hub/settings"
	"tmuxde/internal/hub/ws/wstest"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

const wiringToken = "wiring-test-token-0123456789abcdef"

// hubClient is a logged in machine=hub socket on a hub without a local
// node.
type hubClient struct {
	t   *testing.T
	ctx context.Context
	c   *wstest.Client
	cfg config.Config
	url string
	// held are messages read while waiting for another type.
	held []map[string]any
}

func newHubClient(t *testing.T) *hubClient {
	t.Helper()
	dir := t.TempDir()
	cfg := config.Config{
		DisableLocal: true,
		AuthToken:    wiringToken,
		AllowedPaths: []string{dir},
		ConfigDir:    filepath.Join(dir, "config"),
		Home:         dir,
	}
	a, err := newApp(cfg, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	hs := httptest.NewServer(a.handler)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = a.relay.Shutdown(ctx)
		a.machines.Close()
		a.updater.Close()
		hs.Close()
	})

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	c, err := wstest.Dial(ctx, "ws"+strings.TrimPrefix(hs.URL, "http")+"/_relay?machine=hub", nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	if err := c.Login(ctx, wiringToken); err != nil {
		t.Fatal(err)
	}
	h := &hubClient{t: t, ctx: ctx, c: c, cfg: cfg, url: hs.URL}
	h.readType("auth:success")
	return h
}

// readType returns the first message of type want, held or read next. It
// holds the messages it reads past, since a broadcast and a result may
// arrive in either order.
func (h *hubClient) readType(want string) map[string]any {
	h.t.Helper()
	for i, msg := range h.held {
		if msg["type"] == want {
			h.held = append(h.held[:i], h.held[i+1:]...)
			return msg
		}
	}
	for {
		ch, data, err := h.c.Read(h.ctx)
		if err != nil {
			h.t.Fatalf("waiting for %s: %v", want, err)
		}
		if ch != seal.ChannelHub {
			h.t.Fatalf("got a frame on channel %s, a hub socket carries H only", ch)
		}
		var msg map[string]any
		if err := json.Unmarshal(data, &msg); err != nil {
			h.t.Fatal(err)
		}
		if msg["type"] == want {
			return msg
		}
		h.held = append(h.held, msg)
	}
}

// request sends one hub:request and returns its hub:result, decoded and
// validated as the browser would.
func (h *hubClient) request(fields map[string]any) *server.HubResult {
	h.t.Helper()
	msg := map[string]any{"type": "hub:request"}
	for k, v := range fields {
		msg[k] = v
	}
	data, err := json.Marshal(msg)
	if err != nil {
		h.t.Fatal(err)
	}
	if err := h.c.Send(h.ctx, seal.ChannelHub, data); err != nil {
		h.t.Fatal(err)
	}
	raw, err := json.Marshal(h.readType("hub:result"))
	if err != nil {
		h.t.Fatal(err)
	}
	decoded, err := server.Decode(raw)
	if err != nil {
		h.t.Fatalf("hub:result %s: %v", raw, err)
	}
	res := decoded.(*server.HubResult)
	if res.RequestID != fields["requestId"] {
		h.t.Fatalf("answer for %s, want %s", res.RequestID, fields["requestId"])
	}
	return res
}

// TestUserDocumentsWiring runs the hub without a local node. A
// document:put on the hub socket lands in the config dir and comes back as
// settings:changed, sealed on channel H.
func TestUserDocumentsWiring(t *testing.T) {
	h := newHubClient(t)
	body := `{"appearance.theme":"light"}`
	res := h.request(map[string]any{"requestId": "put", "op": "document:put", "name": "settings", "ifMatch": "*", "text": body})
	if !res.OK || res.Result.ETag != settings.ETag([]byte(body)) {
		t.Fatalf("document:put answered %+v", res)
	}
	msg := h.readType("settings:changed")
	if msg["name"] != settings.NameSettings || msg["etag"] != res.Result.ETag {
		t.Fatalf("settings:changed = %v, want name settings and etag %s", msg, res.Result.ETag)
	}
	stored, err := os.ReadFile(filepath.Join(h.cfg.ConfigDir, "settings.json"))
	if err != nil || string(stored) != body {
		t.Fatalf("settings.json = %q, %v", stored, err)
	}

	res = h.request(map[string]any{"requestId": "get", "op": "document:get", "name": "keybindings"})
	if !res.OK || *res.Result.Text != "[]" || res.Result.ETag != settings.ETag([]byte("[]")) {
		t.Fatalf("document:get answered %+v", res)
	}
	res = h.request(map[string]any{"requestId": "stale", "op": "document:put", "name": "settings",
		"ifMatch": settings.ETag([]byte("{}")), "text": "{}"})
	if res.OK || res.Error.Code != server.HubCodeStale {
		t.Fatalf("stale put answered %+v", res)
	}

	// The themes document lands in themes.json and is checked on the hub.
	res = h.request(map[string]any{"requestId": "themes-get", "op": "document:get", "name": "themes"})
	if !res.OK || *res.Result.Text != "{}" || res.Result.ETag != settings.ETag([]byte("{}")) {
		t.Fatalf("themes document:get answered %+v", res)
	}
	themes := `{"themes":[{"id":"deepSea","name":"Deep Sea","scheme":"dark"}]}`
	res = h.request(map[string]any{"requestId": "themes-put", "op": "document:put", "name": "themes",
		"ifMatch": res.Result.ETag, "text": themes})
	if !res.OK || res.Result.ETag != settings.ETag([]byte(themes)) {
		t.Fatalf("themes document:put answered %+v", res)
	}
	msg = h.readType("settings:changed")
	if msg["name"] != settings.NameThemes || msg["etag"] != res.Result.ETag {
		t.Fatalf("settings:changed = %v, want name themes and etag %s", msg, res.Result.ETag)
	}
	stored, err = os.ReadFile(filepath.Join(h.cfg.ConfigDir, "themes.json"))
	if err != nil || string(stored) != themes {
		t.Fatalf("themes.json = %q, %v", stored, err)
	}
	res = h.request(map[string]any{"requestId": "themes-bad", "op": "document:put", "name": "themes",
		"ifMatch": "*", "text": `{"themes":[{"id":"x","name":"X","scheme":"dark","colors":{"brand":"url(x)"}}]}`})
	if res.OK || res.Error.Code != server.HubCodeInvalidDocument {
		t.Fatalf("themes put with url( answered %+v", res)
	}
}

// TestHubRequestsWiring checks the inventory and update operations, and
// that none of the old HTTP routes answers, with or without a token.
func TestHubRequestsWiring(t *testing.T) {
	h := newHubClient(t)
	res := h.request(map[string]any{"requestId": "machines", "op": "machines:list"})
	if !res.OK || string(res.Result.Machines) != "[]" {
		t.Fatalf("machines:list answered %+v", res)
	}
	res = h.request(map[string]any{"requestId": "status", "op": "updates:status"})
	if !res.OK || res.Result.Op != "updates:status" {
		t.Fatalf("updates:status answered %+v", res)
	}
	var status struct {
		Components []map[string]any `json:"components"`
		Snapshot   any              `json:"snapshot"`
	}
	if err := json.Unmarshal(res.Result.Status, &status); err != nil || len(status.Components) == 0 || status.Snapshot != nil {
		t.Fatalf("status %s, %v", res.Result.Status, err)
	}
	res = h.request(map[string]any{"requestId": "job", "op": "updates:job", "id": "none"})
	if res.OK || res.Error.Code != server.HubCodeNotFound {
		t.Fatalf("updates:job answered %+v", res)
	}

	for _, path := range []string{"/machines", "/user/settings", "/user/keybindings", "/updates", "/updates/check", "/updates/jobs"} {
		for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodPut} {
			req, err := http.NewRequest(method, h.url+path, strings.NewReader("{}"))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Authorization", "Bearer "+wiringToken)
			req.Header.Set("If-Match", "*")
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			got, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			if resp.StatusCode != http.StatusNotFound || string(got) != "Not found" {
				t.Errorf("%s %s = %d %q, want 404", method, path, resp.StatusCode, got)
			}
		}
	}
}
