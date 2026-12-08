package ws

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"tmuxde/internal/hub/accesslog"
	"tmuxde/internal/hub/conns"
	"tmuxde/internal/hub/dictation"
	"tmuxde/internal/node"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

const chromeOnLinux = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

func TestPendingRequestLimit(t *testing.T) {
	h := newHarness(t, nil)
	c := h.dial(t, nil)
	c.login()
	conn, ok := h.srv.Conns().Get("conn-1")
	if !ok {
		t.Fatal("authenticated connection missing")
	}
	started := make(chan struct{})
	release, cancel := context.WithCancel(t.Context())
	defer cancel()
	conn.Enqueue(func(context.Context) error {
		close(started)
		<-release.Done()
		return nil
	})
	receive(t, "blocked handler", started)
	for range conns.MaxPendingTasks {
		if !conn.Enqueue(func(context.Context) error { return nil }) {
			t.Fatal("queue filled early")
		}
	}
	c.ping(1)
	c.expectClose(websocket.StatusTryAgainLater, "Too many pending requests")
	cancel()
	waitFor(t, "overloaded connection removal", func() bool { return h.srv.Conns().Count() == 0 })
	other := h.dial(t, nil)
	other.login()
	other.ping(2)
	other.expect(pong(2))
}

func TestOrigin(t *testing.T) {
	tests := []struct {
		name    string
		origins []string
		origin  string
		allowed bool
	}{
		{"no origin header", []string{allowedOrigin}, "", true},
		{"listed origin", []string{"https://other.test", allowedOrigin}, allowedOrigin, true},
		{"unlisted origin", []string{allowedOrigin}, "http://evil.test", false},
		// Exact match, as the relay did. Config stores origins the way
		// browsers send them.
		{"other case", []string{allowedOrigin}, "http://TMUXDE.test", false},
		{"trailing slash", []string{allowedOrigin}, allowedOrigin + "/", false},
		{"other port", []string{allowedOrigin}, allowedOrigin + ":8080", false},
		{"null origin", []string{allowedOrigin}, "null", false},
		{"empty list allows all", nil, "http://evil.test", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := newHarness(t, func(o *Options) { o.Origins = tt.origins })
			var hdr http.Header
			if tt.origin != "" {
				hdr = header("Origin", tt.origin)
			}
			if !tt.allowed {
				h.dialStatus(t, hdr, http.StatusForbidden, "Forbidden origin")
				if n := h.srv.Conns().Count(); n != 0 {
					t.Fatalf("Count = %d after a refused origin", n)
				}
				return
			}
			c := h.dial(t, hdr)
			c.login()
		})
	}
}

func TestUpgradeOnlyOnRelayPath(t *testing.T) {
	h := newHarness(t, nil)
	tests := []struct {
		path   string
		status int
	}{
		{"/_relay/x", http.StatusNotFound},
		{"/", http.StatusNotFound},
		// A plain GET on the right path is not an upgrade.
		{Path, http.StatusUpgradeRequired},
	}
	for _, tt := range tests {
		rec := httptest.NewRecorder()
		h.srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tt.path, nil))
		if rec.Code != tt.status {
			t.Errorf("GET %s = %d, want %d", tt.path, rec.Code, tt.status)
		}
	}
}

// A text frame closes the socket at any point. The node never sees one.
func TestTextFrameCloses(t *testing.T) {
	t.Run("before the handshake", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, nil)
		c.sendText(`{"type":"auth","token":"` + testToken + `"}`)
		c.expectClose(websocket.StatusUnsupportedData, "Binary frames only")
	})
	t.Run("after login", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, nil)
		c.login()
		receive(t, "node open", h.node.opened)
		c.sendText(`{"type":"session:list"}`)
		c.expectClose(websocket.StatusUnsupportedData, "Binary frames only")
		if got := h.node.handled(); len(got) != 0 {
			t.Fatalf("node got %d frames", len(got))
		}
	})
}

func TestAuthTimeout(t *testing.T) {
	const timeout = 300 * time.Millisecond

	t.Run("fires without a hello", func(t *testing.T) {
		h := newHarness(t, func(o *Options) { o.AuthTimeout = timeout })
		c := h.dial(t, nil)
		c.expectClose(websocket.StatusPolicyViolation, "Authentication timeout")
	})

	t.Run("covers the confirm", func(t *testing.T) {
		h := newHarness(t, func(o *Options) { o.AuthTimeout = timeout })
		c := h.dial(t, nil)
		psk, err := seal.HubPSK(testToken)
		if err != nil {
			t.Fatal(err)
		}
		in, err := seal.NewHubInitiator(psk)
		if err != nil {
			t.Fatal(err)
		}
		defer in.Close()
		c.writeFrame(in.Hello())
		if hd, _ := c.nextFrame(); hd.Kind != seal.KindReply {
			t.Fatalf("got %s, want the reply", hd.Kind)
		}
		// No confirm follows.
		c.expectClose(websocket.StatusPolicyViolation, "Authentication timeout")
	})

	t.Run("login stops it", func(t *testing.T) {
		h := newHarness(t, func(o *Options) { o.AuthTimeout = timeout })
		c := h.dial(t, nil)
		c.login()
		// Time passing is the point here.
		<-time.After(3 * timeout)
		c.ping(1)
		c.expect(pong(1))
	})
}

// A first frame that is no hub hello gets a plaintext alert and a close.
func TestHelloRefused(t *testing.T) {
	short := append(seal.Header{Channel: seal.ChannelHub, Kind: seal.KindHello}.Append(nil), byte(seal.ModeHub), 1, 2, 3)
	// A whole device hello is above the handshake read limit, see
	// TestHandshakeFrameLimit. The mode is refused before the size.
	device := append(seal.Header{Channel: seal.ChannelHub, Kind: seal.KindHello}.Append(nil), byte(seal.ModeDevice))
	device = append(device, make([]byte, 64)...)
	data := append(seal.Header{Channel: seal.ChannelHub, Kind: seal.KindData}.Append(nil), make([]byte, 32)...)
	oldVersion := bytes.Clone(short)
	oldVersion[0] = 1
	tests := []struct {
		name  string
		frame []byte
		alert seal.Alert
	}{
		{"short hello", short, seal.AlertHandshake},
		{"device mode on H", device, seal.AlertHandshake},
		{"data first", data, seal.AlertHandshake},
		{"old version", oldVersion, seal.AlertVersion},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := newHarness(t, nil)
			c := h.dial(t, nil)
			c.writeFrame(tt.frame)
			c.expectFrame(seal.AlertFrame(seal.ChannelHub, tt.alert))
			c.expectClose(websocket.StatusPolicyViolation, "Handshake failed")
		})
	}
}

// N frames before the hub confirm close the socket and never reach a
// node.
func TestNodeFrameBeforeHub(t *testing.T) {
	hello := nodeFrame(seal.KindHello, 0, []byte{byte(seal.ModeDevice), 1, 2})

	t.Run("first frame", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, nil)
		c.writeFrame(hello)
		c.expectClose(websocket.StatusPolicyViolation, "Protocol error")
	})

	t.Run("between hello and confirm", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, nil)
		psk, err := seal.HubPSK(testToken)
		if err != nil {
			t.Fatal(err)
		}
		in, err := seal.NewHubInitiator(psk)
		if err != nil {
			t.Fatal(err)
		}
		defer in.Close()
		c.writeFrame(in.Hello())
		c.writeFrame(hello)
		if hd, _ := c.nextFrame(); hd.Kind != seal.KindReply {
			t.Fatalf("got %s, want the reply", hd.Kind)
		}
		c.expectClose(websocket.StatusPolicyViolation, "Protocol error")
		waitFor(t, "connection removal", func() bool { return h.srv.Conns().Count() == 0 })
		select {
		case id := <-h.node.opened:
			t.Fatalf("node opened %d without a confirm", id)
		default:
		}
		if got := h.node.handled(); len(got) != 0 {
			t.Fatalf("node got %d frames", len(got))
		}
	})
}

// A wrong token fails the confirm with alert auth. Failures are not
// counted per address, so the right token still signs in after many.
func TestInvalidToken(t *testing.T) {
	h := newHarness(t, nil)
	for range 8 {
		h.dial(t, nil).expectAlert("wrong-token-0123456789", seal.AlertAuth)
	}
	h.dial(t, nil).login()
	if got := h.node.handled(); len(got) != 0 {
		t.Fatalf("node got %d frames", len(got))
	}
}

func TestAuthSuccess(t *testing.T) {
	t.Run("payload and label", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, header("User-Agent", chromeOnLinux))
		c.loginOnly(testToken)
		c.expect(wantAuthSuccess)
		c.expect(wantServerInfo)

		if id := receive(t, "node open", h.node.opened); id != 1 {
			t.Fatalf("node opened connection %d, want 1", id)
		}
		list := h.srv.Conns().Summary()
		if len(list) != 1 || list[0].Label != "Chrome on Linux" || list[0].RemoteAddr != "127.0.0.1" {
			t.Fatalf("Summary = %+v", list)
		}
	})

	t.Run("unknown agent gets the fallback label", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, header("User-Agent", "curl/8.5.0"))
		c.login()
		if list := h.srv.Conns().Summary(); len(list) != 1 || list[0].Label != "A device" {
			t.Fatalf("Summary = %+v", list)
		}
	})

	t.Run("dictation feature", func(t *testing.T) {
		h := newHarness(t, func(o *Options) { o.DictationAvailable = func() bool { return true } })
		c := h.dial(t, nil)
		c.loginOnly(testToken)
		c.expect(strings.TrimSuffix(wantAuthSuccess, `]}`) + `,"dictation"]}`)
		c.expect(wantServerInfo)
	})

	t.Run("node open failure closes", func(t *testing.T) {
		h := newHarness(t, nil)
		h.node.openErr = errors.New("no tmux")
		c := h.dial(t, nil)
		c.login()
		c.expectClose(websocket.StatusInternalError, "Internal error")
	})
}

func TestRateLimit(t *testing.T) {
	t.Run("during the handshake a flood closes", func(t *testing.T) {
		h := newHarness(t, func(o *Options) { o.RateLimit = 1 })
		c := h.dial(t, nil)
		// The hello passes, the confirm is the second frame.
		err := c.loginWith(testToken)
		var ce websocket.CloseError
		if !errors.As(err, &ce) || ce.Code != websocket.StatusPolicyViolation || ce.Reason != "Too many messages" {
			t.Fatalf("login = %v, want close 1008 Too many messages", err)
		}
	})

	t.Run("after login", func(t *testing.T) {
		clk := newClock()
		var waits atomic.Int32
		h := newHarness(t, func(o *Options) {
			o.Now = clk.Now
			o.RateLimit = 3
			o.Wait = func(d time.Duration) {
				waits.Add(1)
				clk.Advance(d)
			}
		})
		c := h.dial(t, nil)
		// Hello and confirm are the first two frames of the window.
		c.login()
		receive(t, "node open", h.node.opened)
		c.ping(1)
		c.expect(pong(1))
		// An H message is opened, so the sequence holds, then dropped.
		c.ping(2)
		c.expectError(CodeRateLimited, "Too many messages")

		// The window is fixed. A new one starts a second later and the
		// connection is still open.
		clk.Advance(999 * time.Millisecond)
		c.ping(3)
		c.expectError(CodeRateLimited, "Too many messages")
		clk.Advance(time.Millisecond)
		c.ping(4)
		c.expect(pong(4))

		// An N frame cannot be dropped without breaking the sequence the
		// node expects. One past the limit is held until the next window,
		// then forwarded. The socket stays open.
		c.writeFrame(nodeFrame(seal.KindHello, 0, []byte{1}))
		c.writeFrame(nodeFrame(seal.KindData, 0, make([]byte, 16)))
		c.writeFrame(nodeFrame(seal.KindData, 1, make([]byte, 16)))
		waitFor(t, "held frame delivery", func() bool { return len(h.node.handled()) == 3 })
		if got := waits.Load(); got != 1 {
			t.Fatalf("reader waited %d times, want 1", got)
		}
		c.ping(5)
		c.expect(pong(5))
	})

	t.Run("a held frame closes if the window does not move", func(t *testing.T) {
		clk := newClock()
		h := newHarness(t, func(o *Options) {
			o.Now = clk.Now
			o.RateLimit = 3
			o.Wait = func(time.Duration) {}
		})
		c := h.dial(t, nil)
		c.login()
		receive(t, "node open", h.node.opened)
		c.writeFrame(nodeFrame(seal.KindHello, 0, []byte{1}))
		c.writeFrame(nodeFrame(seal.KindData, 0, make([]byte, 16)))
		c.expectClose(websocket.StatusPolicyViolation, "Too many messages")
	})
}

// H carries hub messages only. The hub answers ping and dictation and
// refuses everything else without passing it on.
func TestHubChannel(t *testing.T) {
	h := newHarness(t, nil)
	c := h.dial(t, nil)
	c.login()
	receive(t, "node open", h.node.opened)

	// One client for every step, so these are not subtests.
	c.ping(42.5)
	c.expect(pong(42.5))

	// Dropped types are not in the registry. auth is one of them now.
	c.sendHubRaw(`{"type":"auth","token":"` + testToken + `"}`)
	c.expectError(CodeInvalidMessage, `unknown message type: "auth"`)
	c.sendHubRaw(`{"type":"device:approve","requestId":"r1","approve":true}`)
	c.expectError(CodeInvalidMessage, `unknown message type: "device:approve"`)

	raw := `{"type":"session:kill"}`
	_, err := client.Decode([]byte(raw))
	if err == nil {
		t.Fatal("decode accepted a session:kill without name")
	}
	c.sendHubRaw(raw)
	c.expectError(CodeInvalidMessage, err.Error())

	// A node message on H never reaches the node.
	c.send(map[string]string{"type": "session:list"})
	c.expectError(CodeWrongChannel, "Node messages travel sealed on the node channel")

	// Replies keep the order of the requests.
	c.ping(1)
	c.send(map[string]string{"type": "session:kill", "name": "work"})
	c.ping(2)
	c.expect(pong(1))
	c.expectError(CodeWrongChannel, "Node messages travel sealed on the node channel")
	c.expect(pong(2))

	// Dictation without a speech service answers as the relay did.
	c.send(map[string]string{"type": "dictation:start", "id": "d1"})
	c.expect(`{"type":"dictation:error","id":"d1","code":"UNAVAILABLE","message":"Dictation is not enabled on this machine"}`)
	c.send(map[string]string{"type": "dictation:audio", "id": "d1", "pcm": "AAAA"})
	c.expect(`{"type":"dictation:error","id":"d1","code":"NOT_FOUND","message":"No dictation is running"}`)
	c.send(map[string]string{"type": "dictation:stop", "id": "d1"})
	c.expect(`{"type":"dictation:error","id":"d1","code":"NOT_FOUND","message":"No dictation is running"}`)
	// Cancel says nothing. The pong comes next.
	c.send(map[string]string{"type": "dictation:cancel", "id": "d1"})
	c.ping(5)
	c.expect(pong(5))

	if got := h.node.handled(); len(got) != 0 {
		t.Fatalf("node got %d frames from H", len(got))
	}
}

// A socket without a machine, such as machine=hub, carries H only.
func TestHubSocket(t *testing.T) {
	h := newHarness(t, func(o *Options) {
		o.Node = nil
		o.Resolve = func(id string) (Target, error) {
			if id != "hub" {
				return Target{}, errors.New("unexpected machine " + id)
			}
			return Target{Info: server.ServerInfo{Type: "server:info", Platform: "linux"}, Features: []string{}}, nil
		}
	})
	c := dialURL(t, h.url+"?machine=hub", nil)
	c.loginOnly(testToken)
	c.read()
	c.expect(`{"type":"server:info","hostname":"","platform":"linux","uptime":1234.5}`)
	c.send(map[string]string{"type": "session:list"})
	c.expectError(CodeMachineRequired, "Select a machine")
	c.ping(1)
	c.expect(pong(1))
	c.writeFrame(nodeFrame(seal.KindHello, 0, []byte{byte(seal.ModeDevice)}))
	c.expectClose(websocket.StatusPolicyViolation, "Protocol error")
}

// The hub copies N frames both ways byte for byte and in order, behind and
// before its own H messages.
func TestNodeFrameForwarding(t *testing.T) {
	h := newHarness(t, nil)
	c := h.dial(t, nil)
	c.login()
	id := receive(t, "node open", h.node.opened)

	in := [][]byte{
		nodeFrame(seal.KindHello, 0, []byte{byte(seal.ModeDevice), 1, 2, 3}),
		nodeFrame(seal.KindData, 0, bytes.Repeat([]byte{0xA5}, 16)),
		nodeFrame(seal.KindData, 1, bytes.Repeat([]byte("x"), 4096)),
	}
	for _, f := range in {
		c.writeFrame(f)
	}
	for i, want := range in {
		if got := receive(t, "node frame", h.node.got); !bytes.Equal(got, want) {
			t.Fatalf("node frame %d differs", i)
		}
	}

	sink := h.node.sink(t, id)
	ctx, cancel := ctxLimit()
	defer cancel()
	out := [][]byte{
		nodeFrame(seal.KindReply, 0, []byte{byte(seal.ModeDevice), 9}),
		nodeFrame(seal.KindData, 0, bytes.Repeat([]byte{0x5A}, 40)),
		seal.AlertFrame(seal.ChannelNode, seal.AlertUnknownDevice),
	}
	for _, f := range out {
		if err := sink.SendFrame(ctx, f); err != nil {
			t.Fatalf("SendFrame: %v", err)
		}
	}
	for _, f := range out {
		c.expectFrame(f)
	}

	// A node never speaks on H, and a broken frame never goes out.
	if err := sink.SendFrame(ctx, seal.AlertFrame(seal.ChannelHub, seal.AlertAuth)); !errors.Is(err, errNotNodeFrame) {
		t.Fatalf("SendFrame on H = %v, want errNotNodeFrame", err)
	}
	if err := sink.SendFrame(ctx, []byte{seal.Version, 1}); err == nil {
		t.Fatal("SendFrame took a short frame")
	}

	// Node frames and hub replies share one queue.
	last := nodeFrame(seal.KindData, 1, []byte("0123456789abcdef"))
	if err := sink.SendFrame(ctx, last); err != nil {
		t.Fatal(err)
	}
	c.ping(7)
	c.expectFrame(last)
	c.expect(pong(7))
}

// An endpoint that closes its sink drops the socket after the frames it
// sent before.
func TestSinkCloseDropsSocket(t *testing.T) {
	h := newHarness(t, nil)
	c := h.dial(t, nil)
	c.login()
	id := receive(t, "node open", h.node.opened)
	sink := h.node.sink(t, id)
	ctx, cancel := ctxLimit()
	defer cancel()
	last := nodeFrame(seal.KindData, 5, []byte(`{"type":"pair:done"}0123456789`))
	if err := sink.SendFrame(ctx, last); err != nil {
		t.Fatal(err)
	}
	sink.Close()
	c.expectFrame(last)
	c.expectClose(websocket.StatusTryAgainLater, "Machine connection ended")
	if got := receive(t, "node close", h.node.closed); got != id {
		t.Fatalf("node closed %d, want %d", got, id)
	}
	waitFor(t, "connection removal", func() bool { return h.srv.Conns().Count() == 0 })
}

// A failed HandleSealed means the channel is broken, so the socket closes.
func TestHandleSealedErrorCloses(t *testing.T) {
	h := newHarness(t, nil)
	h.node.setHandle(func(context.Context, node.ConnID, []byte) error { return errors.New("bad sequence") })
	c := h.dial(t, nil)
	c.login()
	receive(t, "node open", h.node.opened)
	c.writeFrame(nodeFrame(seal.KindData, 3, make([]byte, 16)))
	c.expectClose(websocket.StatusTryAgainLater, "Machine connection ended")
}

// Broadcasts, replies and node frames come from many goroutines. Sealing
// in the single writer keeps sequence order equal to wire order, so the
// browser opens every H frame.
func TestConcurrentSendOrder(t *testing.T) {
	h := newHarness(t, nil)
	a := h.dial(t, nil)
	a.login()
	id := receive(t, "node open", h.node.opened)
	b := h.dial(t, nil)
	b.login()
	receive(t, "node open", h.node.opened)

	const senders, each, nodeFrames = 8, 50, 100
	type tally struct {
		settings map[int][]int
		pongs    int
		node     int
		err      error
	}
	read := func(c *wsClient, wantH, wantN int) <-chan tally {
		done := make(chan tally, 1)
		go func() {
			res := tally{settings: map[int][]int{}}
			defer func() { done <- res }()
			for res.node < wantN || res.pongs+countAll(res.settings) < wantH {
				frame, err := c.ReadFrame(context.Background())
				if err != nil {
					res.err = err
					return
				}
				hd, _, err := seal.ParseFrame(frame)
				if err != nil {
					res.err = err
					return
				}
				if hd.Channel == seal.ChannelNode {
					res.node++
					continue
				}
				plaintext, err := c.OpenHub(frame)
				if err != nil {
					res.err = err
					return
				}
				var msg struct {
					Type string `json:"type"`
					ETag string `json:"etag"`
				}
				if err := json.Unmarshal(plaintext, &msg); err != nil {
					res.err = err
					return
				}
				switch msg.Type {
				case "pong":
					res.pongs++
				case "settings:changed":
					var s, n int
					if _, err := fmt.Sscanf(msg.ETag, "s%d-%d", &s, &n); err != nil {
						res.err = err
						return
					}
					res.settings[s] = append(res.settings[s], n)
				}
			}
		}()
		return done
	}
	const pings = 20
	doneA := read(a, senders*each+pings, nodeFrames)
	doneB := read(b, senders*each, 0)

	var wg sync.WaitGroup
	for s := range senders {
		wg.Go(func() {
			for n := range each {
				msg := &server.SettingsChanged{Type: "settings:changed", Name: "settings", ETag: fmt.Sprintf("s%d-%d", s, n)}
				h.srv.Conns().Broadcast(msg, nil)
			}
		})
	}
	sink := h.node.sink(t, id)
	wg.Go(func() {
		for n := range nodeFrames {
			if err := sink.SendFrame(context.Background(), nodeFrame(seal.KindData, uint64(n), make([]byte, 24))); err != nil {
				t.Errorf("SendFrame: %v", err)
				return
			}
		}
	})
	for i := range pings {
		a.ping(float64(i))
	}
	wg.Wait()

	for name, done := range map[string]<-chan tally{"a": doneA, "b": doneB} {
		res := receive(t, "reads of "+name, done)
		if res.err != nil {
			t.Fatalf("%s: %v", name, res.err)
		}
		for s := range senders {
			got := res.settings[s]
			if len(got) != each {
				t.Fatalf("%s: sender %d delivered %d messages, want %d", name, s, len(got), each)
			}
			for n, v := range got {
				if v != n {
					t.Fatalf("%s: sender %d out of order: %v", name, s, got)
				}
			}
		}
	}
}

func countAll(m map[int][]int) int {
	n := 0
	for _, v := range m {
		n += len(v)
	}
	return n
}

// A full device handshake runs through the hub to a real node responder.
// The hub never holds N keys, so it can only copy frames.
func TestDeviceHandshakeThroughHub(t *testing.T) {
	nodeKey, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	devKey, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	ep := newEchoNode(nodeKey, devKey.PublicKey())
	h := newHarness(t, func(o *Options) { o.Node = ep })

	t.Run("paired device", func(t *testing.T) {
		c := h.dial(t, nil)
		c.login()
		ctx, cancel := ctxLimit()
		defer cancel()
		if err := c.OpenNode(ctx, devKey, nodeKey.PublicKey()); err != nil {
			t.Fatal(err)
		}
		type got struct {
			ch  seal.Channel
			msg string
			err error
		}
		msgs := make(chan got, 8)
		go func() {
			for {
				ch, msg, err := c.Read(context.Background())
				msgs <- got{ch, string(msg), err}
				if err != nil {
					return
				}
			}
		}()
		receive(t, "node keys", c.NodeReady())
		if err := c.Send(ctx, seal.ChannelNode, []byte(`{"type":"session:list"}`)); err != nil {
			t.Fatal(err)
		}
		if g := receive(t, "echo", msgs); g.err != nil || g.ch != seal.ChannelNode || g.msg != `{"type":"session:list"}` {
			t.Fatalf("got %+v, want the echo on N", g)
		}
		c.ping(3)
		if g := receive(t, "pong", msgs); g.err != nil || g.ch != seal.ChannelHub || g.msg != pong(3) {
			t.Fatalf("got %+v, want the pong on H", g)
		}
	})

	t.Run("unknown device", func(t *testing.T) {
		other, err := seal.GenerateKey()
		if err != nil {
			t.Fatal(err)
		}
		c := h.dial(t, nil)
		c.login()
		ctx, cancel := ctxLimit()
		defer cancel()
		if err := c.OpenNode(ctx, other, nodeKey.PublicKey()); err != nil {
			t.Fatal(err)
		}
		_, _, err = c.Read(ctx)
		var pa *seal.PeerAlert
		if !errors.As(err, &pa) || pa.Channel != seal.ChannelNode || pa.Alert != seal.AlertUnknownDevice {
			t.Fatalf("Read = %v, want alert unknown-device on N", err)
		}
		c.expectClose(websocket.StatusTryAgainLater, "Machine connection ended")
	})
}

// echoNode is a sealed endpoint with a real device responder. It echoes
// every plaintext back on N.
type echoNode struct {
	key    *seal.PrivateKey
	device *seal.PublicKey

	mu    sync.Mutex
	conns map[node.ConnID]*echoConn
}

type echoConn struct {
	out  node.FrameSink
	resp *seal.Responder
	sess *seal.Session
}

func newEchoNode(key *seal.PrivateKey, device *seal.PublicKey) *echoNode {
	return &echoNode{key: key, device: device, conns: map[node.ConnID]*echoConn{}}
}

func (n *echoNode) OpenSealed(_ context.Context, id node.ConnID, out node.FrameSink) error {
	n.mu.Lock()
	n.conns[id] = &echoConn{out: out}
	n.mu.Unlock()
	return nil
}

func (n *echoNode) HandleSealed(ctx context.Context, id node.ConnID, frame []byte) error {
	n.mu.Lock()
	c := n.conns[id]
	n.mu.Unlock()
	if c == nil {
		return errors.New("not open")
	}
	switch {
	case c.sess == nil && c.resp == nil:
		r, err := seal.NewNodeResponder(seal.NodeConfig{
			Key:     n.key,
			Devices: 1,
			LookupDevice: func(id string) (*seal.PublicKey, bool) {
				return n.device, id == n.device.DeviceID()
			},
		})
		if err != nil {
			return err
		}
		reply, err := r.ReadHello(frame)
		if err != nil {
			r.Close()
			alert, _ := seal.AlertFor(err)
			_ = c.out.SendFrame(ctx, seal.AlertFrame(seal.ChannelNode, alert))
			c.out.Close()
			return nil
		}
		c.resp = r
		return c.out.SendFrame(ctx, reply)
	case c.sess == nil:
		_, s, err := c.resp.ReadConfirm(frame)
		c.resp.Close()
		c.resp = nil
		if err != nil {
			c.out.Close()
			return err
		}
		c.sess = s
		return nil
	}
	plaintext, err := c.sess.Open(frame)
	if err != nil {
		return err
	}
	return c.sess.SealTo(plaintext, func(f []byte) error { return c.out.SendFrame(ctx, f) })
}

func (n *echoNode) CloseSealed(id node.ConnID) {
	n.mu.Lock()
	c := n.conns[id]
	delete(n.conns, id)
	n.mu.Unlock()
	if c == nil {
		return
	}
	if c.resp != nil {
		c.resp.Close()
	}
	if c.sess != nil {
		c.sess.Close()
	}
}

func TestFrameLimit(t *testing.T) {
	h := newHarness(t, nil)
	c := h.dial(t, nil)
	c.login()
	receive(t, "node open", h.node.opened)
	c.writeFrame(nodeFrame(seal.KindData, 0, make([]byte, MaxFrame-seal.HeaderSize)))
	if got := receive(t, "node frame", h.node.got); len(got) != MaxFrame {
		t.Fatalf("node got %d bytes, want %d", len(got), MaxFrame)
	}
	c.writeFrame(nodeFrame(seal.KindData, 1, make([]byte, MaxFrame-seal.HeaderSize+1)))
	ce := readClose(t, c)
	if ce.Code != websocket.StatusMessageTooBig {
		t.Fatalf("closed with %d %q, want 1009", ce.Code, ce.Reason)
	}
	waitFor(t, "connection removal", func() bool { return h.srv.Conns().Count() == 0 })
}

// readClose reads until the close and returns it.
func readClose(t *testing.T, c *wsClient) websocket.CloseError {
	t.Helper()
	ctx, cancel := ctxLimit()
	defer cancel()
	for {
		_, _, err := c.Conn.Read(ctx)
		if err == nil {
			continue
		}
		var ce websocket.CloseError
		if !errors.As(err, &ce) {
			t.Fatalf("read: %v, want a close frame", err)
		}
		return ce
	}
}

// The connection cap is one total. It does not key on the address.
func TestCaps(t *testing.T) {
	h := newHarness(t, func(o *Options) { o.MaxConns = 1 })
	first := h.dial(t, nil)
	first.login()
	// Admission is refused before the upgrade.
	h.dialStatus(t, header("X-Forwarded-For", "192.0.2.2"), http.StatusServiceUnavailable, "Server at capacity")
	if n := h.srv.handshakes.Waiting(); n != 0 {
		t.Fatalf("Waiting = %d, want the refused request to hold no slot", n)
	}
	if n := h.srv.Conns().Count(); n != 1 {
		t.Fatalf("Count = %d, want 1", n)
	}
	first.ping(1)
	first.expect(pong(1))
}

// Sockets that wait in the hub handshake are capped in total, whatever
// their address. One more gets HTTP 503 before the upgrade and is never
// registered. A socket gives its slot back when it signs in, fails, times
// out or leaves.
func TestHandshakeCap(t *testing.T) {
	waiting := func(t *testing.T, h *harness, n int) {
		t.Helper()
		waitFor(t, fmt.Sprintf("%d sockets in handshake", n), func() bool { return h.srv.handshakes.Waiting() == n })
	}
	t.Run("slots come back", func(t *testing.T) {
		h := newHarness(t, func(o *Options) { o.MaxHandshakes = 2 })
		first := h.dial(t, nil)
		second := h.dial(t, nil)
		waiting(t, h, 2)
		h.dialStatus(t, header("X-Forwarded-For", "192.0.2.7"), http.StatusServiceUnavailable, reasonHandshakesFull)
		if n := h.srv.Conns().Count(); n != 2 {
			t.Fatalf("Count = %d, want the refused socket unregistered", n)
		}
		first.login()
		waiting(t, h, 1)
		second.Close()
		waiting(t, h, 0)
		h.dial(t, nil).expectAlert("wrong-token-0123456789", seal.AlertAuth)
		waiting(t, h, 0)
	})
	t.Run("timeout", func(t *testing.T) {
		h := newHarness(t, func(o *Options) { o.AuthTimeout = 100 * time.Millisecond })
		h.dial(t, nil).expectClose(websocket.StatusPolicyViolation, reasonAuthTimeout)
		waiting(t, h, 0)
	})
	t.Run("total", func(t *testing.T) {
		h := newHarness(t, func(o *Options) { o.MaxHandshakes = 1 })
		first := h.dial(t, header("X-Forwarded-For", "192.0.2.1"))
		waiting(t, h, 1)
		h.dialStatus(t, header("X-Forwarded-For", "192.0.2.2"), http.StatusServiceUnavailable, reasonHandshakesFull)
		first.login()
		waiting(t, h, 0)
		h.dial(t, header("X-Forwarded-For", "192.0.2.2")).login()
	})
}

// A socket that fails before it signs in gives back its handshake slot and
// its registry slot before its close handshake. A peer that never answers
// the close holds neither, and its handler ends within CloseGrace instead
// of the library's 5 s.
func TestPreAuthFailureFreesSlots(t *testing.T) {
	short := append(seal.Header{Channel: seal.ChannelHub, Kind: seal.KindHello}.Append(nil), byte(seal.ModeHub), 1, 2, 3)
	slotsFree := func(h *harness) bool {
		return h.srv.handshakes.Waiting() == 0 && h.srv.Conns().Count() == 0
	}
	// ended waits until every slot is back and the handler has returned,
	// and checks it took less than the library's close wait.
	ended := func(t *testing.T, h *harness, start time.Time) {
		t.Helper()
		waitFor(t, "slots and handler", func() bool { return slotsFree(h) && len(h.srv.openSockets()) == 0 })
		if d := time.Since(start); d > 2*time.Second {
			t.Fatalf("socket ended after %v, want CloseGrace", d)
		}
	}

	t.Run("slots before the close", func(t *testing.T) {
		h := newHarness(t, func(o *Options) { o.CloseGrace = 3 * time.Second })
		c := h.dial(t, nil)
		c.writeFrame(short)
		waitFor(t, "slots", func() bool { return slotsFree(h) })
		// The close handshake still waits for the peer.
		if n := len(h.srv.openSockets()); n != 1 {
			t.Fatalf("open sockets = %d, want the close still running", n)
		}
		c.expectFrame(seal.AlertFrame(seal.ChannelHub, seal.AlertHandshake))
		c.expectClose(websocket.StatusPolicyViolation, reasonHandshake)
		waitFor(t, "handler", func() bool { return len(h.srv.openSockets()) == 0 })
	})
	t.Run("refused hello", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, nil)
		start := time.Now()
		// The client never reads again, so it never answers the close.
		c.writeFrame(short)
		ended(t, h, start)
	})
	t.Run("wrong token", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, nil)
		start := time.Now()
		var pa *seal.PeerAlert
		if err := c.loginWith("wrong-token-0123456789"); !errors.As(err, &pa) || pa.Alert != seal.AlertAuth {
			t.Fatalf("login = %v, want alert auth", err)
		}
		ended(t, h, start)
	})
	t.Run("auth timeout", func(t *testing.T) {
		h := newHarness(t, func(o *Options) { o.AuthTimeout = 100 * time.Millisecond })
		start := time.Now()
		h.dial(t, nil)
		ended(t, h, start)
	})
	t.Run("peer leaves", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, nil)
		start := time.Now()
		c.Close()
		ended(t, h, start)
	})
}

// Until the hub confirm verifies, an inbound frame is at most a hub hello
// plus a small margin. One byte more closes with 1009 and gives back both
// slots. The confirm raises the limit to MaxFrame, see TestFrameLimit.
func TestHandshakeFrameLimit(t *testing.T) {
	initiator := func(t *testing.T) *seal.Initiator {
		t.Helper()
		psk, err := seal.HubPSK(testToken)
		if err != nil {
			t.Fatal(err)
		}
		in, err := seal.NewHubInitiator(psk)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(in.Close)
		return in
	}
	// hello is a hub mode hello frame of size bytes, too long to parse.
	hello := func(size int) []byte {
		f := append(seal.Header{Channel: seal.ChannelHub, Kind: seal.KindHello}.Append(nil), byte(seal.ModeHub))
		return append(f, make([]byte, size-len(f))...)
	}
	tooBig := func(t *testing.T, h *harness, c *wsClient) {
		t.Helper()
		if ce := readClose(t, c); ce.Code != websocket.StatusMessageTooBig {
			t.Fatalf("closed with %d %q, want 1009", ce.Code, ce.Reason)
		}
		waitFor(t, "slots", func() bool { return h.srv.handshakes.Waiting() == 0 && h.srv.Conns().Count() == 0 })
	}

	if n := len(initiator(t).Hello()); n != hubHelloFrame {
		t.Fatalf("hub hello is %d bytes, hubHelloFrame %d", n, hubHelloFrame)
	}
	t.Run("at the limit", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, nil)
		c.writeFrame(hello(maxHandshakeFrame))
		// Read whole and refused for its size by the handshake.
		c.expectFrame(seal.AlertFrame(seal.ChannelHub, seal.AlertHandshake))
		c.expectClose(websocket.StatusPolicyViolation, reasonHandshake)
	})
	t.Run("over the limit", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, nil)
		c.writeFrame(hello(maxHandshakeFrame + 1))
		tooBig(t, h, c)
	})
	t.Run("over the limit before the confirm", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, nil)
		c.writeFrame(initiator(t).Hello())
		if hd, _ := c.nextFrame(); hd.Kind != seal.KindReply {
			t.Fatalf("got %s, want the reply", hd.Kind)
		}
		c.writeFrame(nodeFrame(seal.KindData, 0, make([]byte, maxHandshakeFrame+1-seal.HeaderSize)))
		tooBig(t, h, c)
	})
	t.Run("raised after the confirm", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, nil)
		c.login()
		receive(t, "node open", h.node.opened)
		c.writeFrame(nodeFrame(seal.KindData, 0, make([]byte, maxHandshakeFrame+1-seal.HeaderSize)))
		if got := receive(t, "node frame", h.node.got); len(got) != maxHandshakeFrame+1 {
			t.Fatalf("node got %d bytes, want %d", len(got), maxHandshakeFrame+1)
		}
	})
}

func TestIdleReaper(t *testing.T) {
	h := newHarness(t, func(o *Options) {
		o.IdleTimeout = 100 * time.Millisecond
		o.IdleSweep = 10 * time.Millisecond
	})
	c := h.dial(t, nil)
	c.login()
	c.expectClose(websocket.StatusNormalClosure, "Idle timeout")
	waitFor(t, "connection removal", func() bool { return h.srv.Conns().Count() == 0 })
}

func TestLiveness(t *testing.T) {
	const interval = 50 * time.Millisecond
	h := newHarness(t, func(o *Options) { o.PingInterval = interval })

	// This one reads, so its pings get pongs.
	alive := h.dial(t, nil)
	alive.login()
	msgs, _ := alive.pump()
	// This one never reads again, so no pong ever comes back.
	silent := h.dial(t, nil)
	silent.login()

	waitFor(t, "the silent socket to be dropped", func() bool { return h.srv.Conns().Count() == 1 })
	// Time passing is the point here: several ticks with pongs.
	<-time.After(4 * interval)
	if n := h.srv.Conns().Count(); n != 1 {
		t.Fatalf("Count = %d, want the reading socket kept", n)
	}
	alive.ping(9)
	if got := receive(t, "pong", msgs); got != pong(9) {
		t.Fatalf("got %s, want pong", got)
	}
}

func TestShutdown(t *testing.T) {
	h := newHarness(t, nil)
	reader := h.dial(t, nil)
	reader.login()
	_, errs := reader.pump()
	// Never reads, so it never answers the close. The grace period ends
	// it.
	silent := h.dial(t, nil)
	silent.login()
	// Never logs in. Shutdown closes it all the same.
	h.dial(t, nil)

	start := time.Now()
	ctx, cancel := ctxLimit()
	defer cancel()
	if err := h.srv.Shutdown(ctx); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Fatalf("Shutdown took %v", d)
	}
	err := receive(t, "reader close", errs)
	var ce websocket.CloseError
	if !errors.As(err, &ce) || ce.Code != websocket.StatusGoingAway || ce.Reason != "Server shutting down" {
		t.Fatalf("reader got %v, want 1001 Server shutting down", err)
	}
	if n := h.srv.Conns().Count(); n != 0 {
		t.Fatalf("Count = %d after Shutdown", n)
	}
	h.dialStatus(t, nil, http.StatusServiceUnavailable, "Server shutting down")
}

func TestNodeLifecycle(t *testing.T) {
	h := newHarness(t, nil)

	// No node calls for a socket that never logs in.
	c := h.dial(t, nil)
	c.Conn.Close(websocket.StatusNormalClosure, "")
	waitFor(t, "connection removal", func() bool { return h.srv.Conns().Count() == 0 })
	select {
	case id := <-h.node.opened:
		t.Fatalf("node opened %d without login", id)
	case id := <-h.node.closed:
		t.Fatalf("node closed %d without login", id)
	default:
	}

	c = h.dial(t, nil)
	c.login()
	id := receive(t, "node open", h.node.opened)
	c.Conn.Close(websocket.StatusNormalClosure, "")
	if got := receive(t, "node close", h.node.closed); got != id {
		t.Fatalf("node closed %d, want %d", got, id)
	}
}

// A socket bound to a remote machine must leave the registry when the
// browser goes, like a local one. The machine link watcher used to wait
// for the removal it was blocking, so every such socket held its address
// slot until the hub restarted.
func TestRemoteNodeLifecycle(t *testing.T) {
	t.Run("browser closes", func(t *testing.T) {
		h, n := remoteHarness(t)
		for range 3 {
			c := h.dial(t, nil)
			c.loginRemote()
			id := receive(t, "node open", n.opened)
			c.Conn.Close(websocket.StatusNormalClosure, "")
			if got := receive(t, "node close", n.closed); got != id {
				t.Fatalf("node closed %d, want %d", got, id)
			}
			waitFor(t, "connection removal", func() bool { return h.srv.Conns().Count() == 0 })
		}
	})

	t.Run("browser drops", func(t *testing.T) {
		h, n := remoteHarness(t)
		c := h.dial(t, nil)
		c.loginRemote()
		receive(t, "node open", n.opened)
		// No close handshake, as when a tab is killed.
		c.Conn.CloseNow()
		receive(t, "node close", n.closed)
		waitFor(t, "connection removal", func() bool { return h.srv.Conns().Count() == 0 })
	})

	t.Run("machine link ends", func(t *testing.T) {
		h, n := remoteHarness(t)
		c := h.dial(t, nil)
		c.loginRemote()
		id := receive(t, "node open", n.opened)
		n.end(id)
		c.expectClose(websocket.StatusTryAgainLater, "Machine connection ended")
		receive(t, "node close", n.closed)
		waitFor(t, "connection removal", func() bool { return h.srv.Conns().Count() == 0 })
	})

	t.Run("shutdown", func(t *testing.T) {
		h, n := remoteHarness(t)
		c := h.dial(t, nil)
		c.loginRemote()
		receive(t, "node open", n.opened)
		_, errs := c.pump()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if err := h.srv.Shutdown(ctx); err != nil {
			t.Fatalf("Shutdown: %v", err)
		}
		err := receive(t, "close", errs)
		var ce websocket.CloseError
		if !errors.As(err, &ce) || ce.Code != websocket.StatusGoingAway {
			t.Fatalf("got %v, want 1001", err)
		}
		if count := h.srv.Conns().Count(); count != 0 {
			t.Fatalf("Count = %d after Shutdown", count)
		}
	})
}

// A resolved target describes its machine, and the hub adds its own
// uptime. The resolvers of serve leave it out, so every socket got 0.
func TestResolvedTargetUptime(t *testing.T) {
	resolveTo := func(info server.ServerInfo) func(*Options) {
		return func(o *Options) {
			o.Node = nil
			o.Resolve = func(string) (Target, error) {
				return Target{Node: newFakeNode(), Info: info, Features: []string{}}, nil
			}
		}
	}
	tests := []struct {
		name string
		info server.ServerInfo
		want string
	}{
		{
			"hub uptime",
			server.ServerInfo{Type: "server:info", Hostname: "agent", Platform: "linux"},
			`{"type":"server:info","hostname":"agent","platform":"linux","uptime":1234.5}`,
		},
		{
			"target keeps its own",
			server.ServerInfo{Type: "server:info", Hostname: "agent", Platform: "linux", Uptime: 99},
			`{"type":"server:info","hostname":"agent","platform":"linux","uptime":99}`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := newHarness(t, resolveTo(tt.info))
			c := h.dial(t, nil)
			c.loginOnly(testToken)
			c.read()
			c.expect(tt.want)
		})
	}
}

// A machine that does not resolve fails the socket after the confirm. It
// used to stay authenticated until its close landed: the access log and
// registry listeners saw a connect, and dictation and node messages sent
// before the close were still routed.
func TestUnresolvedMachine(t *testing.T) {
	dialed := make(chan struct{}, 1)
	bridge := dictation.New(dictation.Options{
		// Never dialed. Dial below stands in for it.
		SocketPath: "/nonexistent/stt.sock",
		Logger:     quietLogger(),
		Dial: func(context.Context) (net.Conn, error) {
			select {
			case dialed <- struct{}{}:
			default:
			}
			return nil, errors.New("no speech service")
		},
	})
	// The harness node stays set, so a routed node frame shows up in its
	// record.
	h := newHarness(t, func(o *Options) {
		o.Resolve = func(string) (Target, error) { return Target{}, errors.New("machine offline or not found") }
		o.Dictation = bridge
		o.DictationAvailable = func() bool { return true }
	})
	changed := make(chan struct{}, 8)
	unsubscribe := h.srv.Conns().OnChanged(func() { changed <- struct{}{} })
	defer unsubscribe()

	c := h.dial(t, nil)
	var k *socket
	waitFor(t, "the socket", func() bool {
		socks := h.srv.openSockets()
		if len(socks) != 1 {
			return false
		}
		k = socks[0]
		return true
	})
	// Sent right behind the confirm, as a browser with queued messages
	// does. The hub reads them before its close goes out.
	c.loginOnly(testToken)
	c.send(map[string]string{"type": "dictation:start", "id": "d1"})
	c.writeFrame(nodeFrame(seal.KindHello, 0, []byte{byte(seal.ModeDevice)}))
	c.expectError("MACHINE_OFFLINE", "Machine offline or unavailable")
	if ph := k.getPhase(); ph != phaseFailed {
		t.Errorf("phase %d after a failed resolve, want %d", ph, phaseFailed)
	}
	c.expectClose(websocket.StatusTryAgainLater, "Machine offline")
	// Removal comes after the queued work has run.
	waitFor(t, "connection removal", func() bool { return h.srv.Conns().Count() == 0 })

	k.dictMu.Lock()
	made := k.dict != nil
	k.dictMu.Unlock()
	if made {
		t.Error("dictation:start made a session after a failed resolve")
	}
	if got := h.node.handled(); len(got) != 0 {
		t.Errorf("node got %d frames after a failed resolve", len(got))
	}
	select {
	case <-dialed:
		t.Error("the speech service was dialed after a failed resolve")
	default:
	}
	select {
	case <-changed:
		t.Error("registry listeners saw a connection that never resolved")
	default:
	}
	events, err := accesslog.Read(h.logDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 0 {
		t.Errorf("access log %+v after a failed resolve, want nothing", events)
	}
}

func TestAccessLog(t *testing.T) {
	clk := newClock()
	h := newHarness(t, func(o *Options) { o.Now = clk.Now })
	changed := make(chan struct{}, 8)
	unsubscribe := h.srv.Conns().OnChanged(func() { changed <- struct{}{} })
	defer unsubscribe()

	// A failed login writes nothing.
	h.dial(t, nil).expectAlert("wrong-token-0123456789", seal.AlertAuth)

	c := h.dial(t, header("User-Agent", chromeOnLinux))
	c.login()
	receive(t, "auth change", changed)
	clk.Advance(2500 * time.Millisecond)
	c.Conn.Close(websocket.StatusNormalClosure, "")
	// Removal fires after the disconnect line is written.
	receive(t, "removal change", changed)

	events, err := accesslog.Read(h.logDir)
	if err != nil {
		t.Fatal(err)
	}
	start := newClock().Now()
	want := []accesslog.Event{
		{At: start, Kind: accesslog.Connected, Transport: accesslog.Loopback},
		{At: start.Add(2500 * time.Millisecond), Kind: accesslog.Disconnected, Transport: accesslog.Loopback, Seconds: 3},
	}
	if len(events) != len(want) {
		t.Fatalf("events %+v, want %+v", events, want)
	}
	for i := range want {
		got := events[i]
		if !got.At.Equal(want[i].At) || got.Kind != want[i].Kind || got.Transport != want[i].Transport ||
			got.Seconds != want[i].Seconds || got.Label != "" {
			t.Errorf("event %d = %+v, want %+v", i, got, want[i])
		}
	}
}

func TestForwardedAddress(t *testing.T) {
	t.Run("honoured from loopback", func(t *testing.T) {
		h := newHarness(t, nil)
		c := h.dial(t, header("X-Forwarded-For", "192.0.2.7, 10.0.0.1"))
		c.login()
		if list := h.srv.Conns().Summary(); len(list) != 1 || list[0].RemoteAddr != "192.0.2.7" {
			t.Fatalf("Summary = %+v", list)
		}
		c.Conn.Close(websocket.StatusNormalClosure, "")
		waitFor(t, "connection removal", func() bool { return h.srv.Conns().Count() == 0 })
		events, err := accesslog.Read(h.logDir)
		if err != nil || len(events) != 2 || events[0].Transport != accesslog.LAN {
			t.Fatalf("events %+v, %v, want lan transport", events, err)
		}
	})

	t.Run("honoured over a unix socket", func(t *testing.T) {
		sock := filepath.Join(t.TempDir(), "http.sock")
		ln, err := net.Listen("unix", sock)
		if err != nil {
			t.Fatal(err)
		}
		srv, err := New(Options{Token: testToken, Node: newFakeNode(), Logger: quietLogger()})
		if err != nil {
			t.Fatal(err)
		}
		mux := http.NewServeMux()
		mux.Handle(Path, srv)
		hs := httptest.NewUnstartedServer(mux)
		hs.Listener.Close()
		hs.Listener = ln
		hs.Start()
		t.Cleanup(func() {
			ctx, cancel := ctxLimit()
			defer cancel()
			_ = srv.Shutdown(ctx)
			hs.Close()
		})
		httpClient := &http.Client{Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", sock)
			},
		}}
		for _, tt := range []struct {
			hdr  http.Header
			want string
		}{
			{header("X-Forwarded-For", "192.0.2.9"), "192.0.2.9"},
			{nil, "unknown"},
		} {
			c := dialURL(t, "ws://tmuxde"+Path, &websocket.DialOptions{HTTPClient: httpClient, HTTPHeader: tt.hdr})
			c.loginOnly(testToken)
			c.read()
			c.read()
			list := srv.Conns().Summary()
			if len(list) != 1 || list[0].RemoteAddr != tt.want {
				t.Fatalf("Summary = %+v, want address %q", list, tt.want)
			}
			c.Conn.Close(websocket.StatusNormalClosure, "")
			waitFor(t, "connection removal", func() bool { return srv.Conns().Count() == 0 })
		}
	})
}

func TestNew(t *testing.T) {
	if _, err := New(Options{Node: newFakeNode()}); err == nil {
		t.Error("New accepted an empty token")
	}
	if _, err := New(Options{Token: testToken}); err == nil {
		t.Error("New accepted a nil node")
	}
}

func TestDisconnect(t *testing.T) {
	h := newHarness(t, nil)
	c := h.dial(t, nil)
	c.login()
	id := receive(t, "node open", h.node.opened)
	if !h.srv.Conns().Disconnect("conn-1") {
		t.Fatal("Disconnect(conn-1) = false")
	}
	c.expectClose(websocket.StatusNormalClosure, "Closed from the machine")
	if got := receive(t, "node close", h.node.closed); got != id {
		t.Fatalf("node closed %d, want %d", got, id)
	}
	if h.srv.Conns().Disconnect("conn-1") {
		t.Fatal("second Disconnect(conn-1) = true")
	}
}
