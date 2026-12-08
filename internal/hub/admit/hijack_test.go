package admit

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// closeServer accepts one socket through a HijackWriter, runs CloseWithin
// on it and reports how long that took.
func closeServer(t *testing.T, grace time.Duration) (string, <-chan time.Duration) {
	t.Helper()
	took := make(chan time.Duration, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hw := &HijackWriter{ResponseWriter: w}
		c, err := websocket.Accept(hw, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		if hw.Conn == nil {
			t.Error("Accept left no hijacked connection")
		}
		start := time.Now()
		CloseWithin(c, hw.Conn, grace, websocket.StatusPolicyViolation, "bye")
		took <- time.Since(start)
	}))
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http"), took
}

func dial(t *testing.T, url string) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.CloseNow() })
	return c
}

func waitTook(t *testing.T, took <-chan time.Duration) time.Duration {
	t.Helper()
	select {
	case d := <-took:
		return d
	case <-time.After(5 * time.Second):
		t.Fatal("CloseWithin did not return")
		return 0
	}
}

// A peer that never answers the close gets grace, then the connection
// drops. The close frame went out first. The library alone waits seconds.
func TestCloseWithinSilentPeer(t *testing.T) {
	const grace = 100 * time.Millisecond
	url, took := closeServer(t, grace)
	c := dial(t, url)
	// The client does not read until the server is done.
	if d := waitTook(t, took); d < grace || d > 2*time.Second {
		t.Fatalf("CloseWithin took %v, want about %v", d, grace)
	}
	_, _, err := c.Read(t.Context())
	if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Fatalf("read %v, want the close frame", err)
	}
}

// A peer that answers ends the close handshake well before grace.
func TestCloseWithinAnsweringPeer(t *testing.T) {
	const grace = 3 * time.Second
	url, took := closeServer(t, grace)
	c := dial(t, url)
	_, _, err := c.Read(t.Context())
	if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Fatalf("read %v, want the close frame", err)
	}
	if d := waitTook(t, took); d >= grace {
		t.Fatalf("CloseWithin took %v with an answering peer", d)
	}
}
