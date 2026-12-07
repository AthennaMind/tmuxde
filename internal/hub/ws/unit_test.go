package ws

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

func TestRateLimiter(t *testing.T) {
	t0 := time.Date(2026, 10, 12, 9, 0, 0, 0, time.UTC)
	r := rateLimiter{limit: 3, window: time.Second, start: t0}
	steps := []struct {
		at   time.Duration
		want bool
	}{
		{0, true},
		{100 * time.Millisecond, true},
		{200 * time.Millisecond, true},
		{300 * time.Millisecond, false},
		// Refused frames count too, as count++ came first in the relay.
		{999 * time.Millisecond, false},
		// A new window starts at the first frame after the old one ends,
		// not on a fixed grid.
		{1500 * time.Millisecond, true},
		{2400 * time.Millisecond, true},
		{2450 * time.Millisecond, true},
		{2490 * time.Millisecond, false},
		{2500 * time.Millisecond, true},
	}
	for i, s := range steps {
		if got := r.allow(t0.Add(s.at)); got != s.want {
			t.Fatalf("step %d at %v: allow = %v, want %v", i, s.at, got, s.want)
		}
	}
}

// testSession returns the hub side of a finished hub handshake.
func testSession(t *testing.T) *seal.Session {
	t.Helper()
	psk, err := seal.HubPSK(testToken)
	if err != nil {
		t.Fatal(err)
	}
	in, err := seal.NewHubInitiator(psk)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	r, err := seal.NewHubResponder(psk)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	reply, err := r.ReadHello(in.Hello())
	if err != nil {
		t.Fatal(err)
	}
	confirm, _, err := in.ReadReply(reply)
	if err != nil {
		t.Fatal(err)
	}
	_, sess, err := r.ReadConfirm(confirm)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(sess.Close)
	return sess
}

func TestSend(t *testing.T) {
	newTestSocket := func(t *testing.T) *socket {
		k := &socket{out: make(chan outbound, 1), done: make(chan struct{})}
		k.hub.Store(testSession(t))
		return k
	}
	ok := &server.Pong{Type: "pong", Timestamp: 1}

	t.Run("queues H plaintext for the writer to seal", func(t *testing.T) {
		k := newTestSocket(t)
		if err := k.send(context.Background(), ok); err != nil {
			t.Fatal(err)
		}
		f := <-k.out
		if string(f.data) != `{"type":"pong","timestamp":1}` || !f.hub || f.wireType != "pong" {
			t.Fatalf("item %q hub=%v %q", f.data, f.hub, f.wireType)
		}
	})

	t.Run("refuses before the hub keys", func(t *testing.T) {
		k := &socket{out: make(chan outbound, 1), done: make(chan struct{})}
		if err := k.send(context.Background(), ok); err == nil {
			t.Fatal("queued without hub keys")
		}
	})

	t.Run("refuses a message the browser would reject", func(t *testing.T) {
		k := newTestSocket(t)
		if err := k.send(context.Background(), &server.Pong{Type: "nope"}); err == nil {
			t.Fatal("invalid message queued")
		}
		if err := k.send(context.Background(), nil); err == nil {
			t.Fatal("nil message queued")
		}
		big := &server.Error{Type: "error", Code: "X", Message: strings.Repeat("x", seal.MaxS2CPlaintext)}
		if err := k.send(context.Background(), big); err == nil {
			t.Fatal("message above the seal limit queued")
		}
		if len(k.out) != 0 {
			t.Fatal("queue not empty")
		}
	})

	t.Run("blocks while full until ctx ends", func(t *testing.T) {
		k := newTestSocket(t)
		if err := k.send(context.Background(), ok); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		errs := make(chan error, 1)
		go func() { errs <- k.send(ctx, ok) }()
		select {
		case err := <-errs:
			t.Fatalf("send returned %v on a full queue", err)
		case <-time.After(20 * time.Millisecond):
		}
		cancel()
		if err := <-errs; !errors.Is(err, context.Canceled) {
			t.Fatalf("send = %v, want context.Canceled", err)
		}
	})

	t.Run("wakes blocked senders on stop", func(t *testing.T) {
		k := newTestSocket(t)
		if err := k.send(context.Background(), ok); err != nil {
			t.Fatal(err)
		}
		errs := make(chan error, 1)
		go func() { errs <- k.send(context.Background(), ok) }()
		k.stop()
		if err := <-errs; !errors.Is(err, ErrClosed) {
			t.Fatalf("send = %v, want ErrClosed", err)
		}
	})

	t.Run("refuses after stop even with room", func(t *testing.T) {
		k := newTestSocket(t)
		k.stop()
		k.stop()
		if err := k.send(context.Background(), ok); !errors.Is(err, ErrClosed) {
			t.Fatalf("send = %v, want ErrClosed", err)
		}
	})
}

func TestFrameSinkQueuesNodeFramesOnly(t *testing.T) {
	k := &socket{out: make(chan outbound, 4), done: make(chan struct{})}
	s := frameSink{k}
	f := nodeFrame(seal.KindData, 0, make([]byte, 16))
	if err := s.SendFrame(context.Background(), f); err != nil {
		t.Fatal(err)
	}
	if got := <-k.out; got.hub || &got.data[0] != &f[0] {
		t.Fatal("frame was copied or marked for sealing")
	}
	for _, bad := range [][]byte{
		seal.AlertFrame(seal.ChannelHub, seal.AlertAuth),
		append(seal.Header{Channel: seal.ChannelControl, Kind: seal.KindHello}.Append(nil), 4),
		{seal.Version, byte(seal.ChannelNode)},
	} {
		if err := s.SendFrame(context.Background(), bad); err == nil {
			t.Fatalf("SendFrame took %x", bad)
		}
	}
	if len(k.out) != 0 {
		t.Fatal("queue not empty")
	}
}

func TestFeatures(t *testing.T) {
	base := []string{"repo:request", "repo:history", "file:upload:ack", "file:upload:1gib", "window:step", "pane:step", "repo:watch", "repo:graph", "terminal:search", "terminal:preview", "repo:search", "file:rename:no-replace", "repo:mutate", "repo:content-search", "repo:roots", "repo:baseline", "repo:workspace", "terminal:focus"}
	if got := Features(false); !slices.Equal(got, base) {
		t.Fatalf("Features(false) = %v", got)
	}
	got := Features(true)
	if !slices.Equal(got, append(slices.Clone(base), "dictation")) {
		t.Fatalf("Features(true) = %v", got)
	}
	// Callers get their own copy.
	got[0] = "changed"
	if Features(false)[0] != "repo:request" {
		t.Fatal("Features shares its backing array")
	}
}

func TestDefaultPath(t *testing.T) {
	tests := []struct {
		allowed []string
		home    string
		want    string
	}{
		{[]string{"/srv/work", "/home/dev"}, "/home/dev", "/srv/work"},
		{[]string{"/srv/work/"}, "", "/srv/work"},
		{[]string{"/srv/../srv/./work"}, "", "/srv/work"},
		{nil, "/home/dev", "/home/dev"},
		{nil, "", "/"},
	}
	for _, tt := range tests {
		if got := DefaultPath(tt.allowed, tt.home); got != tt.want {
			t.Errorf("DefaultPath(%q, %q) = %q, want %q", tt.allowed, tt.home, got, tt.want)
		}
	}
}

func TestUptime(t *testing.T) {
	tests := []struct {
		in   string
		want float64
	}{
		{"12345.67 54321.00\n", 12345.67},
		{"0.5 1.0", 0.5},
		{"", 0},
		{"abc 1", 0},
		{"-3 1", 0},
	}
	for _, tt := range tests {
		if got := parseUptime([]byte(tt.in)); got != tt.want {
			t.Errorf("parseUptime(%q) = %v, want %v", tt.in, got, tt.want)
		}
	}
	if got := systemUptime(); got <= 0 {
		t.Errorf("systemUptime = %v, want the uptime from %s", got, uptimeFile)
	}
}
