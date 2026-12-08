package ws

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"tmuxde/internal/hub/accesslog"
	"tmuxde/internal/hub/ws/wstest"
	"tmuxde/internal/node"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

const (
	testToken     = "test-token-0123456789"
	allowedOrigin = "http://tmuxde.test"
	// waitLimit bounds every wait in these tests. Nothing should come
	// close to it.
	waitLimit = 5 * time.Second
	// clientReadLimit lets the test client read any frame the hub may
	// send.
	clientReadLimit = 8 << 20
)

// welcome is what a successful login gets, byte for byte, from a harness
// with the default options.
var (
	wantAuthSuccess = `{"type":"auth:success","serverVersion":"1.0.0",` +
		`"capabilities":{"readOnly":false,"files":"write","scope":"all"},` +
		`"features":["repo:request","repo:history","file:upload:ack","file:upload:1gib","window:step","pane:step","repo:watch","repo:graph","terminal:search","terminal:preview","repo:search","file:rename:no-replace","repo:mutate","repo:content-search","repo:roots","repo:baseline","repo:workspace","terminal:focus"]}`
	wantServerInfo = `{"type":"server:info","hostname":"testhost","platform":"` + runtime.GOOS +
		`","uptime":1234.5,"defaultPath":"/srv/work"}`
)

func quietLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

// clock is a settable clock.
type clock struct {
	mu  sync.Mutex
	now time.Time
}

func newClock() *clock {
	return &clock{now: time.Date(2026, 10, 12, 9, 0, 0, 0, time.UTC)}
}

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

// fakeNode is a sealed endpoint that records frames and never decrypts
// them, like the hub itself. Tests send frames to the browser through its
// sinks. handle, when set, runs for every frame.
type fakeNode struct {
	openErr error

	mu sync.Mutex
	// onClose runs in CloseSealed before it reports on closed.
	onClose func(node.ConnID)
	handle  func(ctx context.Context, id node.ConnID, frame []byte) error
	sinks   map[node.ConnID]node.FrameSink
	frames  [][]byte
	opened  chan node.ConnID
	closed  chan node.ConnID
	got     chan []byte
}

func newFakeNode() *fakeNode {
	return &fakeNode{
		sinks:  map[node.ConnID]node.FrameSink{},
		opened: make(chan node.ConnID, 64),
		closed: make(chan node.ConnID, 64),
		got:    make(chan []byte, 1024),
	}
}

func (n *fakeNode) OpenSealed(_ context.Context, id node.ConnID, out node.FrameSink) error {
	if n.openErr != nil {
		return n.openErr
	}
	n.mu.Lock()
	n.sinks[id] = out
	n.mu.Unlock()
	n.opened <- id
	return nil
}

func (n *fakeNode) HandleSealed(ctx context.Context, id node.ConnID, frame []byte) error {
	n.mu.Lock()
	open := n.sinks[id] != nil
	n.frames = append(n.frames, frame)
	handle := n.handle
	n.mu.Unlock()
	if !open {
		return fmt.Errorf("connection %d not open", id)
	}
	select {
	case n.got <- frame:
	default:
	}
	if handle != nil {
		return handle(ctx, id, frame)
	}
	return nil
}

func (n *fakeNode) CloseSealed(id node.ConnID) {
	n.mu.Lock()
	delete(n.sinks, id)
	onClose := n.onClose
	n.mu.Unlock()
	if onClose != nil {
		onClose(id)
	}
	n.closed <- id
}

func (n *fakeNode) sink(t *testing.T, id node.ConnID) node.FrameSink {
	t.Helper()
	n.mu.Lock()
	defer n.mu.Unlock()
	s := n.sinks[id]
	if s == nil {
		t.Fatalf("connection %d is not open", id)
	}
	return s
}

func (n *fakeNode) setOnClose(fn func(node.ConnID)) {
	n.mu.Lock()
	n.onClose = fn
	n.mu.Unlock()
}

func (n *fakeNode) setHandle(fn func(ctx context.Context, id node.ConnID, frame []byte) error) {
	n.mu.Lock()
	n.handle = fn
	n.mu.Unlock()
}

func (n *fakeNode) handled() [][]byte {
	n.mu.Lock()
	defer n.mu.Unlock()
	return append([][]byte(nil), n.frames...)
}

// linkedNode is a node on another machine, like the remote node of
// package machine. Done of a connection closes when its link to the
// machine ends, and CloseSealed ends the link. Nothing else ends it unless
// a test calls end.
type linkedNode struct {
	*fakeNode

	linkMu sync.Mutex
	links  map[node.ConnID]*nodeLink
}

type nodeLink struct {
	done chan struct{}
	once sync.Once
}

func newLinkedNode() *linkedNode {
	return &linkedNode{fakeNode: newFakeNode(), links: map[node.ConnID]*nodeLink{}}
}

func (n *linkedNode) OpenSealed(ctx context.Context, id node.ConnID, out node.FrameSink) error {
	n.linkMu.Lock()
	n.links[id] = &nodeLink{done: make(chan struct{})}
	n.linkMu.Unlock()
	return n.fakeNode.OpenSealed(ctx, id, out)
}

func (n *linkedNode) CloseSealed(id node.ConnID) {
	n.end(id)
	n.fakeNode.CloseSealed(id)
}

// Done returns a closed channel for a connection that was never opened,
// as the remote node does.
func (n *linkedNode) Done(id node.ConnID) <-chan struct{} {
	n.linkMu.Lock()
	defer n.linkMu.Unlock()
	if l := n.links[id]; l != nil {
		return l.done
	}
	done := make(chan struct{})
	close(done)
	return done
}

// end ends the machine link of a connection, as a lost agent does.
func (n *linkedNode) end(id node.ConnID) {
	n.linkMu.Lock()
	l := n.links[id]
	n.linkMu.Unlock()
	if l != nil {
		l.once.Do(func() { close(l.done) })
	}
}

// remoteHarness is a harness whose sockets all resolve to one linkedNode.
func remoteHarness(t *testing.T) (*harness, *linkedNode) {
	t.Helper()
	n := newLinkedNode()
	h := newHarness(t, func(o *Options) {
		o.Node = nil
		o.Resolve = func(string) (Target, error) {
			return Target{
				Node:     n,
				Info:     server.ServerInfo{Type: "server:info", Hostname: "agent", Platform: "linux"},
				Features: []string{},
			}, nil
		}
	})
	return h, n
}

// loginRemote logs in against a remoteHarness and reads the two welcome
// messages.
func (c *wsClient) loginRemote() {
	c.t.Helper()
	c.loginOnly(testToken)
	c.expect(`{"type":"auth:success","serverVersion":"1.0.0",` +
		`"capabilities":{"readOnly":false,"files":"write","scope":"all"},"features":[]}`)
	c.expect(`{"type":"server:info","hostname":"agent","platform":"linux","uptime":1234.5}`)
}

// harness is a Server behind httptest on loopback.
type harness struct {
	srv    *Server
	node   *fakeNode
	url    string
	logDir string
}

func newHarness(t *testing.T, mutate func(*Options)) *harness {
	t.Helper()
	n := newFakeNode()
	dir := t.TempDir()
	opts := Options{
		Token:       testToken,
		Origins:     []string{allowedOrigin},
		DefaultPath: "/srv/work",
		Node:        n,
		AccessLog:   accesslog.New(dir, quietLogger()),
		Logger:      quietLogger(),
		Hostname:    func() string { return "testhost" },
		Uptime:      func() float64 { return 1234.5 },
	}
	if mutate != nil {
		mutate(&opts)
	}
	srv, err := New(opts)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	mux := http.NewServeMux()
	mux.Handle(Path, srv)
	hs := httptest.NewServer(mux)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
		defer cancel()
		if err := srv.Shutdown(ctx); err != nil {
			t.Errorf("Shutdown: %v", err)
		}
		hs.Close()
	})
	return &harness{
		srv:    srv,
		node:   n,
		url:    "ws" + strings.TrimPrefix(hs.URL, "http") + Path,
		logDir: dir,
	}
}

// wsClient is a browser stand in on top of wstest.
type wsClient struct {
	*wstest.Client
	t *testing.T
}

func (h *harness) dial(t *testing.T, header http.Header) *wsClient {
	t.Helper()
	return dialURL(t, h.url, &websocket.DialOptions{HTTPHeader: header})
}

func dialURL(t *testing.T, url string, opts *websocket.DialOptions) *wsClient {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
	defer cancel()
	c, err := wstest.Dial(ctx, url, opts)
	if err != nil {
		t.Fatalf("dial %s: %v", url, err)
	}
	c.Conn.SetReadLimit(clientReadLimit)
	t.Cleanup(c.Close)
	return &wsClient{Client: c, t: t}
}

// dialStatus dials and expects the handshake to fail with status.
func (h *harness) dialStatus(t *testing.T, header http.Header, status int, body string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
	defer cancel()
	c, resp, err := websocket.Dial(ctx, h.url, &websocket.DialOptions{HTTPHeader: header})
	if err == nil {
		c.CloseNow()
		t.Fatalf("dial succeeded, want HTTP %d", status)
	}
	if resp == nil {
		t.Fatalf("dial: %v, no response", err)
	}
	got, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != status || string(got) != body {
		t.Fatalf("handshake answered %d %q, want %d %q", resp.StatusCode, got, status, body)
	}
}

func ctxLimit() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), waitLimit)
}

// loginWith runs the hub handshake and returns its error.
func (c *wsClient) loginWith(token string) error {
	c.t.Helper()
	ctx, cancel := ctxLimit()
	defer cancel()
	return c.Login(ctx, token)
}

// loginOnly runs the hub handshake with the right token.
func (c *wsClient) loginOnly(token string) {
	c.t.Helper()
	if err := c.loginWith(token); err != nil {
		c.t.Fatalf("login: %v", err)
	}
}

// login logs in and reads the two welcome messages.
func (c *wsClient) login() {
	c.t.Helper()
	c.loginOnly(testToken)
	c.expect(wantAuthSuccess)
	c.expect(wantServerInfo)
}

// expectAlert expects a login that ends with alert, then the close.
func (c *wsClient) expectAlert(token string, alert seal.Alert) {
	c.t.Helper()
	err := c.loginWith(token)
	var pa *seal.PeerAlert
	if !errors.As(err, &pa) || pa.Alert != alert || pa.Channel != seal.ChannelHub {
		c.t.Fatalf("login = %v, want alert %s on H", err, alert)
	}
	c.expectClose(websocket.StatusPolicyViolation, "Handshake failed")
}

// sendText writes a text frame, which the hub refuses.
func (c *wsClient) sendText(data string) {
	c.t.Helper()
	ctx, cancel := ctxLimit()
	defer cancel()
	if err := c.Conn.Write(ctx, websocket.MessageText, []byte(data)); err != nil {
		c.t.Fatalf("write: %v", err)
	}
}

// writeFrame writes a whole frame as it is.
func (c *wsClient) writeFrame(frame []byte) {
	c.t.Helper()
	ctx, cancel := ctxLimit()
	defer cancel()
	if err := c.WriteFrame(ctx, frame); err != nil {
		c.t.Fatalf("write: %v", err)
	}
}

// sendHubRaw seals plaintext on H.
func (c *wsClient) sendHubRaw(plaintext string) {
	c.t.Helper()
	ctx, cancel := ctxLimit()
	defer cancel()
	if err := c.Send(ctx, seal.ChannelHub, []byte(plaintext)); err != nil {
		c.t.Fatalf("send: %v", err)
	}
}

// send seals v as JSON on H.
func (c *wsClient) send(v any) {
	c.t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		c.t.Fatal(err)
	}
	c.sendHubRaw(string(data))
}

// nextFrame reads one frame without opening it.
func (c *wsClient) nextFrame() (seal.Header, []byte) {
	c.t.Helper()
	ctx, cancel := ctxLimit()
	defer cancel()
	frame, err := c.ReadFrame(ctx)
	if err != nil {
		c.t.Fatalf("read: %v", err)
	}
	h, _, err := seal.ParseFrame(frame)
	if err != nil {
		c.t.Fatalf("parse: %v", err)
	}
	return h, frame
}

// read reads one H message and opens it. Anything else fails the test.
func (c *wsClient) read() string {
	c.t.Helper()
	h, frame := c.nextFrame()
	if h.Channel != seal.ChannelHub || h.Kind != seal.KindData {
		c.t.Fatalf("got %s on channel %s, want H data", h.Kind, h.Channel)
	}
	plaintext, err := c.OpenHub(frame)
	if err != nil {
		c.t.Fatalf("open: %v", err)
	}
	return string(plaintext)
}

// expect reads one H message and compares it byte for byte.
func (c *wsClient) expect(want string) {
	c.t.Helper()
	if got := c.read(); got != want {
		c.t.Fatalf("got  %s\nwant %s", got, want)
	}
}

// expectFrame reads one frame and compares it byte for byte.
func (c *wsClient) expectFrame(want []byte) {
	c.t.Helper()
	if _, got := c.nextFrame(); !bytes.Equal(got, want) {
		c.t.Fatalf("got frame %x\nwant      %x", got, want)
	}
}

func (c *wsClient) expectError(code, message string) {
	c.t.Helper()
	data, err := json.Marshal(errorMessage(code, message))
	if err != nil {
		c.t.Fatal(err)
	}
	c.expect(string(data))
}

// expectClose reads and expects the close frame next, with no frame
// before it.
func (c *wsClient) expectClose(code websocket.StatusCode, reason string) {
	c.t.Helper()
	ctx, cancel := ctxLimit()
	defer cancel()
	_, data, err := c.Conn.Read(ctx)
	if err == nil {
		c.t.Fatalf("got frame %x, want close %d", data, code)
	}
	var ce websocket.CloseError
	if !errors.As(err, &ce) {
		c.t.Fatalf("read: %v, want close %d %q", err, code, reason)
	}
	if ce.Code != code || ce.Reason != reason {
		c.t.Fatalf("closed with %d %q, want %d %q", ce.Code, ce.Reason, code, reason)
	}
}

func (c *wsClient) ping(ts float64) {
	c.t.Helper()
	c.send(map[string]any{"type": "ping", "timestamp": ts})
}

func pong(ts float64) string {
	return fmt.Sprintf(`{"type":"pong","timestamp":%v}`, ts)
}

// pump reads H messages in the background, which also answers pings. It
// returns a channel of messages and one for the final read error.
func (c *wsClient) pump() (<-chan string, <-chan error) {
	msgs := make(chan string, 1024)
	errs := make(chan error, 1)
	go func() {
		for {
			frame, err := c.ReadFrame(context.Background())
			if err != nil {
				errs <- err
				return
			}
			plaintext, err := c.OpenHub(frame)
			if err != nil {
				errs <- err
				return
			}
			msgs <- string(plaintext)
		}
	}()
	return msgs, errs
}

// nodeFrame builds an N frame with any payload. The hub never opens it.
func nodeFrame(kind seal.Kind, seq uint64, payload []byte) []byte {
	return append(seal.Header{Channel: seal.ChannelNode, Kind: kind, Seq: seq}.Append(nil), payload...)
}

// waitFor polls cond until it holds. Only for server side state that has
// no event to wait on.
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(waitLimit)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func receive[T any](t *testing.T, what string, ch <-chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(waitLimit):
		t.Fatalf("timed out waiting for %s", what)
		var zero T
		return zero
	}
}

func header(kv ...string) http.Header {
	h := http.Header{}
	for i := 0; i+1 < len(kv); i += 2 {
		h.Add(kv[i], kv[i+1])
	}
	return h
}
