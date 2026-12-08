package main

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"tmuxde/internal/config"
	"tmuxde/internal/hub/ws/wstest"
	"tmuxde/internal/protocol"
)

// lockedBuffer collects log output from many goroutines.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// No log line, at any level, holds a file ticket, a file ID, a query
// string or a path under /_sealed, whatever route a request takes. A media
// request that skips the service worker carries a file ID and a file name
// in its /_sealed path.
func TestLogsHoldNoTicketOrSealedPath(t *testing.T) {
	logs := &lockedBuffer{}
	logger := slog.New(slog.NewJSONHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	dir := t.TempDir()
	// A dev web server that refuses every connection, so the proxy logs.
	dead := httptest.NewServer(http.NotFoundHandler())
	devURL, err := url.Parse(dead.URL)
	if err != nil {
		t.Fatal(err)
	}
	dead.Close()
	cfg := config.Config{
		AuthToken:    wiringToken,
		AllowedPaths: []string{dir},
		ConfigDir:    filepath.Join(dir, "config"),
		Home:         dir,
		DevWebURL:    devURL,
	}
	a, err := newApp(cfg, nil, logger, time.Now())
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
	const fileID = "0123456789abcdef0123456789abcdef"
	const otherID = "fedcba9876543210fedcba9876543210"
	const name = "secret-name.mp4"
	// A ticket opens one file ID on one machine.
	ticket := func(machine string) string {
		res := h.request(map[string]any{"requestId": "t-" + machine, "op": protocol.HubOpFileTicket, "machine": machine, "fileId": fileID})
		if !res.OK || res.Result.Ticket == "" {
			t.Fatalf("file:ticket for %s: %+v", machine, res)
		}
		return res.Result.Ticket
	}
	local, offline := ticket("local"), ticket("offline-machine")
	query := func(machine, id, tk string) string {
		return "machine=" + machine + "&id=" + id + "&ticket=" + url.QueryEscape(tk)
	}

	requests := []struct {
		method, target string
		header         http.Header
		status         int
	}{
		{http.MethodGet, "/file?" + query("local", fileID, local), nil, http.StatusNotFound},
		{http.MethodGet, "/file?" + query("local", fileID, local), http.Header{"Range": {"bytes=0-99"}}, http.StatusNotFound},
		{http.MethodGet, "/file?" + query("offline-machine", fileID, offline), nil, http.StatusServiceUnavailable},
		{http.MethodGet, "/file?" + query("other", fileID, local), nil, http.StatusForbidden},
		{http.MethodGet, "/file?" + query("local", otherID, local), nil, http.StatusForbidden},
		{http.MethodGet, "/file?" + query("local", fileID, local) + "&extra=" + name, nil, http.StatusBadRequest},
		// A malformed file ID never has a ticket.
		{http.MethodGet, "/file?" + query("local", "not-an-id-"+name, local), nil, http.StatusForbidden},
		{http.MethodPost, "/file?" + query("local", fileID, local), nil, http.StatusNotFound},
		{http.MethodGet, "/file/ticket?" + query("local", fileID, local), nil, http.StatusNotFound},
		{http.MethodGet, "/_sealed/" + fileID + "/" + name, nil, http.StatusNotFound},
		{http.MethodGet, "/_sealed/" + fileID + "/" + name + "?ticket=" + url.QueryEscape(local), http.Header{"Range": {"bytes=0-"}}, http.StatusNotFound},
		{http.MethodHead, "/_sealed/" + fileID + "/" + name, nil, http.StatusNotFound},
		{http.MethodGet, "/_relay?machine=local&id=" + fileID + "&ticket=" + url.QueryEscape(local), nil, http.StatusUpgradeRequired},
		{http.MethodGet, "/_agent/stream?ticket=" + url.QueryEscape(local), http.Header{"X-Tmuxde-Ticket": {local}}, http.StatusForbidden},
		{http.MethodGet, "/_agent?id=" + fileID, http.Header{"Origin": {"https://tmuxde.example"}}, http.StatusUnauthorized},
		{http.MethodGet, "/health?ticket=" + url.QueryEscape(local), nil, http.StatusNotFound},
		{http.MethodGet, "/m/local/s/1?ticket=" + url.QueryEscape(local) + "&id=" + fileID, nil, http.StatusBadGateway},
	}
	for _, r := range requests {
		req, err := http.NewRequest(r.method, hs.URL+r.target, nil)
		if err != nil {
			t.Fatal(err)
		}
		for k, v := range r.header {
			req.Header[k] = v
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		if resp.StatusCode != r.status {
			t.Errorf("%s %s = %d, want %d", r.method, r.target, resp.StatusCode, r.status)
		}
	}

	// Give handlers that log after the answer a moment to finish.
	time.Sleep(100 * time.Millisecond)
	out := logs.String()
	if !strings.Contains(out, "web dev server request failed") {
		t.Fatalf("the dev proxy logged nothing, so this test checks too little:\n%s", out)
	}
	for _, secret := range []string{local, url.QueryEscape(local), offline, fileID, otherID, name, "/_sealed", "ticket=", "?"} {
		if strings.Contains(out, secret) {
			t.Errorf("logs hold %q:\n%s", secret, out)
		}
	}
}
