package sealed

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"tmuxde/internal/node"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

const timeout = 5 * time.Second

// fakeNode records what the endpoint passes on.
type fakeNode struct {
	mu        sync.Mutex
	sinks     map[node.ConnID]node.Sink
	closed    []node.ConnID
	stopped   []node.ConnID
	handled   chan client.Message
	handleErr error
}

func newFakeNode() *fakeNode {
	return &fakeNode{sinks: map[node.ConnID]node.Sink{}, handled: make(chan client.Message, 64)}
}

func (f *fakeNode) Open(_ context.Context, id node.ConnID, out node.Sink) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.sinks[id] != nil {
		return errors.New("already open")
	}
	f.sinks[id] = out
	return nil
}

func (f *fakeNode) Handle(_ context.Context, _ node.ConnID, msg client.Message) error {
	f.handled <- msg
	return f.handleErr
}

func (f *fakeNode) Close(id node.ConnID) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.sinks, id)
	f.closed = append(f.closed, id)
}

func (f *fakeNode) StopConn(id node.ConnID) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stopped = append(f.stopped, id)
}

func (f *fakeNode) sink(t *testing.T, id node.ConnID) node.Sink {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	s := f.sinks[id]
	if s == nil {
		t.Fatalf("connection %d is not open on the inner node", id)
	}
	return s
}

// frameSink is a browser socket as the hub sees it.
type frameSink struct {
	frames chan []byte
	closed chan struct{}
	once   sync.Once
}

func newFrameSink() *frameSink {
	return &frameSink{frames: make(chan []byte, 4096), closed: make(chan struct{})}
}

func (s *frameSink) SendFrame(ctx context.Context, frame []byte) error {
	select {
	case <-s.closed:
		return errors.New("socket closed")
	default:
	}
	select {
	case s.frames <- frame:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *frameSink) Close() { s.once.Do(func() { close(s.closed) }) }

func (s *frameSink) next(t *testing.T) []byte {
	t.Helper()
	select {
	case f := <-s.frames:
		return f
	case <-time.After(timeout):
		t.Fatal("no frame from the endpoint")
		return nil
	}
}

func (s *frameSink) isClosed() bool {
	select {
	case <-s.closed:
		return true
	default:
		return false
	}
}

func (s *frameSink) waitClosed(t *testing.T) {
	t.Helper()
	select {
	case <-s.closed:
	case <-time.After(timeout):
		t.Fatal("endpoint did not close the socket")
	}
}

// wantAlert reads the next frame and checks that it is alert a and that
// the socket closes.
func (s *frameSink) wantAlert(t *testing.T, a seal.Alert) {
	t.Helper()
	h, payload, err := seal.ParseFrame(s.next(t))
	if err != nil {
		t.Fatal(err)
	}
	if h.Channel != seal.ChannelNode || h.Kind != seal.KindAlert || seal.Alert(payload[0]) != a {
		t.Fatalf("got %s %s %v, want alert %s on channel node", h.Channel, h.Kind, payload, a)
	}
	s.waitClosed(t)
}

type world struct {
	inner *fakeNode
	store *trust.Store
	ep    *Endpoint
	node  *seal.PublicKey
}

func newWorld(t *testing.T) *world {
	t.Helper()
	store, err := trust.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	inner := newFakeNode()
	ep := New(inner, store, WithName("test machine"), WithPollInterval(10*time.Millisecond))
	pk, err := ep.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	return &world{inner: inner, store: store, ep: ep, node: pk}
}

func mustKey(t *testing.T) *seal.PrivateKey {
	t.Helper()
	k, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	return k
}

// addDevice pairs a new device key straight through the store.
func (w *world) addDevice(t *testing.T) *seal.PrivateKey {
	t.Helper()
	d := mustKey(t)
	if _, err := w.store.AddDevice(d.PublicKey(), "Laptop", "test"); err != nil {
		t.Fatal(err)
	}
	return d
}

// open opens id on the endpoint and closes it at cleanup.
func (w *world) open(t *testing.T, id node.ConnID) *frameSink {
	t.Helper()
	out := newFrameSink()
	if err := w.ep.OpenSealed(t.Context(), id, out); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { w.ep.CloseSealed(id) })
	return out
}

// browser is the Go initiator side of one connection.
type browser struct {
	w    *world
	id   node.ConnID
	out  *frameSink
	sess *seal.Session
}

// connect runs a device handshake for device d on connection id.
func (w *world) connect(t *testing.T, id node.ConnID, d *seal.PrivateKey) *browser {
	t.Helper()
	ini, err := seal.NewDeviceInitiator(d, w.node)
	if err != nil {
		t.Fatal(err)
	}
	defer ini.Close()
	out := w.open(t, id)
	if err := w.ep.HandleSealed(t.Context(), id, ini.Hello()); err != nil {
		t.Fatal(err)
	}
	confirm, sess, err := ini.ReadReply(out.next(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(sess.Close)
	if err := w.ep.HandleSealed(t.Context(), id, confirm); err != nil {
		t.Fatal(err)
	}
	return &browser{w: w, id: id, out: out, sess: sess}
}

func (b *browser) seal(t *testing.T, msg client.Message) []byte {
	t.Helper()
	data, err := protocol.Encode(msg)
	if err != nil {
		t.Fatal(err)
	}
	frame, err := b.sess.Seal(data)
	if err != nil {
		t.Fatal(err)
	}
	return frame
}

func (b *browser) send(t *testing.T, msg client.Message) error {
	t.Helper()
	return b.w.ep.HandleSealed(t.Context(), b.id, b.seal(t, msg))
}

func (b *browser) receive(t *testing.T) server.Message {
	t.Helper()
	plaintext, err := b.sess.Open(b.out.next(t))
	if err != nil {
		t.Fatal(err)
	}
	msg, err := server.Decode(plaintext)
	if err != nil {
		t.Fatal(err)
	}
	return msg
}

func (b *browser) wantError(t *testing.T, code string) *server.Error {
	t.Helper()
	msg := b.receive(t)
	e, ok := msg.(*server.Error)
	if !ok || e.Code != code {
		t.Fatalf("got %+v, want error %s", msg, code)
	}
	return e
}

func TestDeviceSession(t *testing.T) {
	w := newWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	if err := b.send(t, &client.SessionList{Type: "session:list"}); err != nil {
		t.Fatal(err)
	}
	if got := <-w.inner.handled; got.WireType() != "session:list" {
		t.Fatalf("inner node got %s", got.WireType())
	}
	reply := &server.SessionList{Type: "session:list", Sessions: []protocol.SessionInfo{}}
	if err := w.inner.sink(t, 1).Send(t.Context(), reply); err != nil {
		t.Fatal(err)
	}
	if got := b.receive(t); got.WireType() != "session:list" {
		t.Fatalf("browser got %s", got.WireType())
	}

	w.inner.handleErr = errors.New("tmux failed")
	if err := b.send(t, &client.SessionList{Type: "session:list"}); err != nil {
		t.Fatal(err)
	}
	<-w.inner.handled
	if e := b.wantError(t, CodeHandlerError); e.Message != "tmux failed" {
		t.Fatalf("error message %q", e.Message)
	}

	// A message that does not decode gets an error and keeps the socket.
	frame, err := b.sess.Seal([]byte(`{"type":"session:nope"}`))
	if err != nil {
		t.Fatal(err)
	}
	if err := w.ep.HandleSealed(t.Context(), 1, frame); err != nil {
		t.Fatal(err)
	}
	b.wantError(t, CodeInvalidMessage)
	if b.out.isClosed() {
		t.Fatal("socket closed after an invalid message")
	}

	// Trailing zero bytes are padding.
	frame, err = b.sess.Seal([]byte(`{"type":"session:list"}` + "\x00\x00\x00"))
	if err != nil {
		t.Fatal(err)
	}
	w.inner.handleErr = nil
	if err := w.ep.HandleSealed(t.Context(), 1, frame); err != nil {
		t.Fatal(err)
	}
	<-w.inner.handled

	s := w.inner.sink(t, 1)
	w.ep.CloseSealed(1)
	w.inner.mu.Lock()
	closed, open := w.inner.closed, len(w.inner.sinks)
	w.inner.mu.Unlock()
	if len(closed) != 1 || closed[0] != 1 || open != 0 {
		t.Fatalf("inner closes %v, open %d", closed, open)
	}
	if b.out.isClosed() {
		t.Fatal("endpoint asked to close a socket the hub closed")
	}
	// Keys are gone after close.
	if err := s.Send(t.Context(), &server.Error{Type: "error", Code: "TEST", Message: "late"}); !errors.Is(err, seal.ErrClosed) {
		t.Fatalf("send after close gave %v", err)
	}
}

func TestHubOwnedTypesRefused(t *testing.T) {
	w := newWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	for _, msg := range []client.Message{
		&client.Ping{Type: "ping", Timestamp: 1},
		&client.DictationCancel{Type: "dictation:cancel", ID: "d1"},
	} {
		if err := b.send(t, msg); err != nil {
			t.Fatal(err)
		}
		b.wantError(t, CodeInvalidMessage)
	}
	select {
	case msg := <-w.inner.handled:
		t.Fatalf("inner node got hub message %s", msg.WireType())
	default:
	}
	for _, kind := range []string{"ping", "hub:request", "dictation:start", "dictation:audio", "dictation:stop", "dictation:cancel"} {
		if !hubOwned(kind) {
			t.Errorf("%s is not hub owned", kind)
		}
	}
	for _, kind := range client.Types() {
		if hubOwned(kind) && kind != "ping" && kind != "hub:request" && !strings.HasPrefix(kind, "dictation:") {
			t.Errorf("%s is hub owned", kind)
		}
	}
}

func TestReplayClosesSocket(t *testing.T) {
	w := newWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	frame := b.seal(t, &client.SessionList{Type: "session:list"})
	if err := w.ep.HandleSealed(t.Context(), 1, frame); err != nil {
		t.Fatal(err)
	}
	<-w.inner.handled
	if err := w.ep.HandleSealed(t.Context(), 1, frame); !errors.Is(err, seal.ErrSequence) {
		t.Fatalf("replay gave %v", err)
	}
	b.out.waitClosed(t)
	select {
	case msg := <-w.inner.handled:
		t.Fatalf("replayed %s reached the node", msg.WireType())
	default:
	}
	// Nothing goes through after a failure.
	if err := b.send(t, &client.SessionList{Type: "session:list"}); err == nil {
		t.Fatal("frame accepted after replay")
	}
}

func TestTamperedFrameClosesSocket(t *testing.T) {
	w := newWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	frame := b.seal(t, &client.SessionList{Type: "session:list"})
	frame[len(frame)-1] ^= 1
	if err := w.ep.HandleSealed(t.Context(), 1, frame); !errors.Is(err, seal.ErrDecrypt) {
		t.Fatalf("tampered frame gave %v", err)
	}
	b.out.waitClosed(t)
}

func TestConcurrentSendsKeepOrder(t *testing.T) {
	w := newWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	s := w.inner.sink(t, 1)
	const senders, each = 8, 200
	var wg sync.WaitGroup
	for g := range senders {
		wg.Go(func() {
			for i := range each {
				msg := &server.Error{Type: "error", Code: "TEST", Message: fmt.Sprintf("%d %d", g, i)}
				if err := s.Send(t.Context(), msg); err != nil {
					t.Error(err)
					return
				}
			}
		})
	}
	wg.Wait()
	last := make([]int, senders)
	for g := range last {
		last[g] = -1
	}
	for range senders * each {
		e := b.receive(t).(*server.Error)
		var g, i int
		if _, err := fmt.Sscanf(e.Message, "%d %d", &g, &i); err != nil {
			t.Fatal(err)
		}
		if i != last[g]+1 {
			t.Fatalf("sender %d: message %d after %d", g, i, last[g])
		}
		last[g] = i
	}
}

func TestSendFailureClosesSocket(t *testing.T) {
	w := newWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	s := w.inner.sink(t, 1)
	ctx, cancel := context.WithCancel(t.Context())
	// Fill the socket queue, then let one send fail on its context.
	for len(b.out.frames) < cap(b.out.frames) {
		b.out.frames <- nil
	}
	cancel()
	if err := s.Send(ctx, &server.Error{Type: "error", Code: "TEST", Message: "x"}); err == nil {
		t.Fatal("send into a full queue with a dead context succeeded")
	}
	b.out.waitClosed(t)
	// A sequence gap is final.
	if err := s.Send(t.Context(), &server.Error{Type: "error", Code: "TEST", Message: "x"}); err == nil {
		t.Fatal("send succeeded after a gap")
	}
}

func TestTooLargeKeepsSocket(t *testing.T) {
	w := newWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	s := w.inner.sink(t, 1)
	huge := &server.Error{Type: "error", Code: "TEST", Message: strings.Repeat("x", seal.MaxS2CPlaintext)}
	if err := s.Send(t.Context(), huge); !errors.Is(err, seal.ErrTooLarge) {
		t.Fatalf("huge send gave %v", err)
	}
	if b.out.isClosed() {
		t.Fatal("socket closed after a refused send")
	}
	if err := s.Send(t.Context(), &server.Error{Type: "error", Code: "TEST", Message: "after"}); err != nil {
		t.Fatal(err)
	}
	if e := b.wantError(t, "TEST"); e.Message != "after" {
		t.Fatalf("got %q", e.Message)
	}
}

func TestRevokeClosesSocket(t *testing.T) {
	w := newWorld(t)
	d := w.addDevice(t)
	keep := w.addDevice(t)
	b := w.connect(t, 1, d)
	other := w.connect(t, 2, keep)
	if _, err := w.store.RevokeDevice(d.PublicKey().DeviceID()); err != nil {
		t.Fatal(err)
	}
	b.out.waitClosed(t)
	time.Sleep(50 * time.Millisecond)
	if other.out.isClosed() {
		t.Fatal("revoke closed another device")
	}
	// A new hello from the revoked device is refused.
	ini, err := seal.NewDeviceInitiator(d, w.node)
	if err != nil {
		t.Fatal(err)
	}
	defer ini.Close()
	out := w.open(t, 3)
	if err := w.ep.HandleSealed(t.Context(), 3, ini.Hello()); err == nil {
		t.Fatal("revoked device hello accepted")
	}
	out.wantAlert(t, seal.AlertUnknownDevice)
}

// A device paired and revoked between two polls still loses its socket.
func TestRevokeBetweenPolls(t *testing.T) {
	w := newWorld(t)
	w.ep.interval = 200 * time.Millisecond
	first := w.connect(t, 1, w.addDevice(t))
	d := w.addDevice(t)
	b := w.connect(t, 2, d)
	if _, err := w.store.RevokeDevice(d.PublicKey().DeviceID()); err != nil {
		t.Fatal(err)
	}
	b.out.waitClosed(t)
	if first.out.isClosed() {
		t.Fatal("revoke closed another device")
	}
}

func TestSweepStops(t *testing.T) {
	w := newWorld(t)
	w.connect(t, 1, w.addDevice(t))
	w.ep.CloseSealed(1)
	deadline := time.Now().Add(timeout)
	for {
		w.ep.mu.Lock()
		sweeping := w.ep.sweeping
		w.ep.mu.Unlock()
		if !sweeping {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("sweep kept running without device connections")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// One failed devices.json read closes nothing. Two in a row close every
// device connection, and a good read in between starts the count again.
func TestSweepNeedsTwoFailedReads(t *testing.T) {
	w := newWorld(t)
	// No background sweep. The test runs each poll itself.
	w.ep.interval = time.Hour
	b := w.connect(t, 1, w.addDevice(t))
	w.ep.mu.Lock()
	open := []*conn{w.ep.conns[1]}
	w.ep.mu.Unlock()
	path := filepath.Join(w.store.Dir(), trust.DevicesFile)
	// A group writable devices.json is refused, so the read fails.
	broken := func(yes bool) {
		t.Helper()
		mode := os.FileMode(0o600)
		if yes {
			mode = 0o620
		}
		if err := os.Chmod(path, mode); err != nil {
			t.Fatal(err)
		}
	}

	broken(true)
	failed := w.ep.sweepOnce(open, 0)
	if failed != 1 || b.out.isClosed() {
		t.Fatalf("first failure: count %d, closed %v", failed, b.out.isClosed())
	}
	broken(false)
	if failed = w.ep.sweepOnce(open, failed); failed != 0 || b.out.isClosed() {
		t.Fatalf("good read: count %d, closed %v", failed, b.out.isClosed())
	}
	broken(true)
	if failed = w.ep.sweepOnce(open, failed); failed != 1 || b.out.isClosed() {
		t.Fatalf("failure after a good read: count %d, closed %v", failed, b.out.isClosed())
	}
	if failed = w.ep.sweepOnce(open, failed); failed != 2 {
		t.Fatalf("second failure: count %d", failed)
	}
	b.out.waitClosed(t)
}

func TestDeviceAlerts(t *testing.T) {
	t.Run("unpaired", func(t *testing.T) {
		w := newWorld(t)
		ini, err := seal.NewDeviceInitiator(mustKey(t), w.node)
		if err != nil {
			t.Fatal(err)
		}
		defer ini.Close()
		out := w.open(t, 1)
		if err := w.ep.HandleSealed(t.Context(), 1, ini.Hello()); err == nil {
			t.Fatal("hello accepted")
		}
		out.wantAlert(t, seal.AlertUnpaired)
	})
	t.Run("unknown device", func(t *testing.T) {
		w := newWorld(t)
		w.addDevice(t)
		ini, err := seal.NewDeviceInitiator(mustKey(t), w.node)
		if err != nil {
			t.Fatal(err)
		}
		defer ini.Close()
		out := w.open(t, 1)
		if err := w.ep.HandleSealed(t.Context(), 1, ini.Hello()); err == nil {
			t.Fatal("hello accepted")
		}
		out.wantAlert(t, seal.AlertUnknownDevice)
	})
	t.Run("node key", func(t *testing.T) {
		w := newWorld(t)
		d := w.addDevice(t)
		ini, err := seal.NewDeviceInitiator(d, mustKey(t).PublicKey())
		if err != nil {
			t.Fatal(err)
		}
		defer ini.Close()
		out := w.open(t, 1)
		if err := w.ep.HandleSealed(t.Context(), 1, ini.Hello()); err == nil {
			t.Fatal("hello accepted")
		}
		out.wantAlert(t, seal.AlertNodeKey)
	})
	t.Run("version", func(t *testing.T) {
		w := newWorld(t)
		d := w.addDevice(t)
		ini, err := seal.NewDeviceInitiator(d, w.node)
		if err != nil {
			t.Fatal(err)
		}
		defer ini.Close()
		hello := ini.Hello()
		hello[0] = 1
		out := w.open(t, 1)
		if err := w.ep.HandleSealed(t.Context(), 1, hello); err == nil {
			t.Fatal("hello accepted")
		}
		out.wantAlert(t, seal.AlertVersion)
	})
	t.Run("json", func(t *testing.T) {
		w := newWorld(t)
		out := w.open(t, 1)
		if err := w.ep.HandleSealed(t.Context(), 1, []byte(`{"type":"auth"}`)); err == nil {
			t.Fatal("JSON accepted")
		}
		out.wantAlert(t, seal.AlertVersion)
	})
	t.Run("unknown kind", func(t *testing.T) {
		w := newWorld(t)
		out := w.open(t, 1)
		frame := []byte{seal.Version, byte(seal.ChannelNode), 9, 0, 0, 0, 0, 0, 0, 0, 0, 1}
		if err := w.ep.HandleSealed(t.Context(), 1, frame); err == nil {
			t.Fatal("unknown kind accepted")
		}
		out.wantAlert(t, seal.AlertHandshake)
	})
	t.Run("hub mode", func(t *testing.T) {
		w := newWorld(t)
		psk, err := seal.HubPSK("token-token-token")
		if err != nil {
			t.Fatal(err)
		}
		ini, err := seal.NewHubInitiator(psk)
		if err != nil {
			t.Fatal(err)
		}
		defer ini.Close()
		hello := ini.Hello()
		// Same hello on channel N.
		hello[1] = byte(seal.ChannelNode)
		out := w.open(t, 1)
		if err := w.ep.HandleSealed(t.Context(), 1, hello); err == nil {
			t.Fatal("hub hello accepted")
		}
		out.wantAlert(t, seal.AlertHandshake)
	})
	t.Run("bad confirm", func(t *testing.T) {
		w := newWorld(t)
		d := w.addDevice(t)
		ini, err := seal.NewDeviceInitiator(d, w.node)
		if err != nil {
			t.Fatal(err)
		}
		defer ini.Close()
		out := w.open(t, 1)
		if err := w.ep.HandleSealed(t.Context(), 1, ini.Hello()); err != nil {
			t.Fatal(err)
		}
		confirm, sess, err := ini.ReadReply(out.next(t))
		if err != nil {
			t.Fatal(err)
		}
		defer sess.Close()
		confirm[len(confirm)-1] ^= 1
		if err := w.ep.HandleSealed(t.Context(), 1, confirm); err == nil {
			t.Fatal("bad confirm accepted")
		}
		out.waitClosed(t)
		// Device mode sends no alert after keys exist.
		select {
		case f := <-out.frames:
			t.Fatalf("frame after a failed device confirm: %x", f[:seal.HeaderSize])
		default:
		}
		w.inner.mu.Lock()
		opened := len(w.inner.sinks)
		w.inner.mu.Unlock()
		if opened != 0 {
			t.Fatal("inner node opened without a confirm")
		}
	})
}

// pair runs pair mode with code text on connection id up to pair:node.
func (w *world) pair(t *testing.T, id node.ConnID, text string) (*browser, error) {
	t.Helper()
	code, err := seal.ParsePairCode(text)
	if err != nil {
		t.Fatal(err)
	}
	ini, err := seal.NewPairInitiator(code)
	if err != nil {
		t.Fatal(err)
	}
	defer ini.Close()
	out := w.open(t, id)
	b := &browser{w: w, id: id, out: out}
	if err := w.ep.HandleSealed(t.Context(), id, ini.Hello()); err != nil {
		return b, err
	}
	confirm, _, err := ini.ReadReply(out.next(t))
	if err != nil {
		t.Fatal(err)
	}
	if err := w.ep.HandleSealed(t.Context(), id, confirm); err != nil {
		return b, err
	}
	sess, err := ini.ReadConfirm(out.next(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(sess.Close)
	b.sess = sess
	return b, nil
}

func (b *browser) receiveJSON(t *testing.T, v any) {
	t.Helper()
	plaintext, err := b.sess.Open(b.out.next(t))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(plaintext, v); err != nil {
		t.Fatal(err)
	}
}

func (b *browser) sendJSON(t *testing.T, v any) error {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	frame, err := b.sess.Seal(data)
	if err != nil {
		t.Fatal(err)
	}
	return b.w.ep.HandleSealed(t.Context(), b.id, frame)
}

func TestPairing(t *testing.T) {
	w := newWorld(t)
	code, err := w.store.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	b, err := w.pair(t, 1, strings.ToLower(code.Text))
	if err != nil {
		t.Fatal(err)
	}
	var hello map[string]any
	b.receiveJSON(t, &hello)
	var pn pairNode
	data, _ := json.Marshal(hello)
	if err := json.Unmarshal(data, &pn); err != nil {
		t.Fatal(err)
	}
	if pn.Type != "pair:node" || pn.Name != "test machine" || !bytes.Equal(pn.PublicKey, w.node.Bytes()) || len(hello) != 3 {
		t.Fatalf("pair:node = %v", hello)
	}
	d := mustKey(t)
	if err := b.sendJSON(t, map[string]any{"type": "pair:device", "publicKey": d.PublicKey().Bytes(), "name": " Work laptop "}); err != nil {
		t.Fatal(err)
	}
	var done map[string]string
	b.receiveJSON(t, &done)
	if done["type"] != "pair:done" || done["deviceId"] != d.PublicKey().DeviceID() || len(done) != 2 {
		t.Fatalf("pair:done = %v", done)
	}
	b.out.waitClosed(t)
	stored, err := w.store.Device(d.PublicKey().DeviceID())
	if err != nil {
		t.Fatal(err)
	}
	if stored.Name != "Work laptop" || stored.AddedBy != "code "+code.ID+" by cli" {
		t.Fatalf("stored device %+v", stored)
	}
	if _, err := w.store.LookupPairing(code.ID); !errors.Is(err, trust.ErrBadCode) {
		t.Fatalf("code still live: %v", err)
	}
	w.inner.mu.Lock()
	opened := len(w.inner.sinks)
	w.inner.mu.Unlock()
	if opened != 0 {
		t.Fatal("pair mode opened the inner node")
	}

	// The new device connects in device mode.
	dev := w.connect(t, 2, d)
	if err := dev.send(t, &client.SessionList{Type: "session:list"}); err != nil {
		t.Fatal(err)
	}
	<-w.inner.handled

	// The burned code pairs nothing.
	again, err := w.pair(t, 3, code.Text)
	if err == nil {
		t.Fatal("burned code accepted")
	}
	again.out.wantAlert(t, seal.AlertBadCode)
}

func TestPairingRejectsBadDevice(t *testing.T) {
	for name, msg := range map[string]any{
		"wrong type": map[string]any{"type": "pair:node", "publicKey": mustKey(t).PublicKey().Bytes(), "name": "x"},
		"bad key":    map[string]any{"type": "pair:device", "publicKey": []byte("short"), "name": "x"},
		"bad name":   map[string]any{"type": "pair:device", "publicKey": mustKey(t).PublicKey().Bytes(), "name": "a\x01b"},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			code, err := w.store.CreatePairing("cli")
			if err != nil {
				t.Fatal(err)
			}
			b, err := w.pair(t, 1, code.Text)
			if err != nil {
				t.Fatal(err)
			}
			var pn pairNode
			b.receiveJSON(t, &pn)
			if err := b.sendJSON(t, msg); err == nil {
				t.Fatal("bad pair:device accepted")
			}
			b.out.waitClosed(t)
			if n, _ := w.store.DeviceCount(); n != 0 {
				t.Fatal("device stored")
			}
			// A valid confirm proved the code, so it is not burned.
			if _, err := w.store.LookupPairing(code.ID); err != nil {
				t.Fatalf("code lost: %v", err)
			}
		})
	}
}

func TestPairingDefaultName(t *testing.T) {
	w := newWorld(t)
	code, err := w.store.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	b, err := w.pair(t, 1, code.Text)
	if err != nil {
		t.Fatal(err)
	}
	var pn pairNode
	b.receiveJSON(t, &pn)
	d := mustKey(t)
	if err := b.sendJSON(t, map[string]any{"type": "pair:device", "publicKey": d.PublicKey().Bytes(), "name": ""}); err != nil {
		t.Fatal(err)
	}
	stored, err := w.store.Device(d.PublicKey().DeviceID())
	if err != nil || stored.Name != defaultDeviceName {
		t.Fatalf("stored %+v, %v", stored, err)
	}
}

// wrongSecret returns a code with the ID of text and another secret.
func wrongSecret(t *testing.T, id string) string {
	t.Helper()
	other, err := seal.GeneratePairCode()
	if err != nil {
		t.Fatal(err)
	}
	return id + strings.ReplaceAll(other.Text(), "-", "")[seal.PairCodeIDLength:]
}

func TestPairingBadCodeBurns(t *testing.T) {
	w := newWorld(t)
	code, err := w.store.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	for i := range trust.MaxAttempts {
		id := node.ConnID(i + 1)
		b, err := w.pair(t, id, wrongSecret(t, code.ID))
		if err == nil {
			t.Fatalf("attempt %d: wrong secret accepted", i)
		}
		b.out.wantAlert(t, seal.AlertBadCode)
		w.ep.CloseSealed(id)
	}
	// Five failures burned the code. The right secret now gets a decoy
	// reply and fails at the confirm, like any code that is not live.
	b, err := w.pair(t, 100, code.Text)
	if err == nil {
		t.Fatal("burned code accepted")
	}
	b.out.wantAlert(t, seal.AlertBadCode)
	if _, err := w.store.LookupPairing(code.ID); !errors.Is(err, trust.ErrBadCode) {
		t.Fatalf("code not burned: %v", err)
	}
}

func TestPairingAbandonedCounts(t *testing.T) {
	w := newWorld(t)
	code, err := w.store.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := seal.ParsePairCode(code.Text)
	if err != nil {
		t.Fatal(err)
	}
	for i := range trust.MaxAttempts {
		id := node.ConnID(i + 1)
		ini, err := seal.NewPairInitiator(parsed)
		if err != nil {
			t.Fatal(err)
		}
		out := w.open(t, id)
		if err := w.ep.HandleSealed(t.Context(), id, ini.Hello()); err != nil {
			t.Fatal(err)
		}
		out.next(t)
		ini.Close()
		// Hello without a confirm counts once the socket closes.
		w.ep.CloseSealed(id)
	}
	if _, err := w.store.LookupPairing(code.ID); !errors.Is(err, trust.ErrBadCode) {
		t.Fatalf("abandoned attempts did not burn the code: %v", err)
	}
}

// An unknown code ID gets a decoy reply and fails at the confirm. It counts
// nowhere, so a flood of unknown IDs leaves live codes working.
func TestPairingUnknownCode(t *testing.T) {
	w := newWorld(t)
	live, err := w.store.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	for i := range 3 * trust.MaxAttempts {
		other, err := seal.GeneratePairCode()
		if err != nil {
			t.Fatal(err)
		}
		if other.ID() == live.ID {
			continue
		}
		id := node.ConnID(i + 1)
		b, err := w.pair(t, id, other.Text())
		if err == nil {
			t.Fatal("unknown code accepted")
		}
		b.out.wantAlert(t, seal.AlertBadCode)
		w.ep.CloseSealed(id)
	}
	if p, err := w.store.LookupPairing(live.ID); err != nil || p.Attempts != 0 {
		t.Fatalf("live code after unknown codes: %+v, %v", p, err)
	}
	if _, err := w.pair(t, 100, live.Text); err != nil {
		t.Fatalf("live code refused after unknown codes: %v", err)
	}
}

func TestHandleUnknownConnection(t *testing.T) {
	w := newWorld(t)
	if err := w.ep.HandleSealed(t.Context(), 9, []byte{2}); !errors.Is(err, ErrNotOpen) {
		t.Fatalf("got %v", err)
	}
	w.ep.CloseSealed(9)
	out := w.open(t, 1)
	if err := w.ep.OpenSealed(t.Context(), 1, out); err == nil {
		t.Fatal("second open of one ID accepted")
	}
}

func TestEncodeBaselineBudget(t *testing.T) {
	root, content := "/repo", strings.Repeat("a\tb\n", 100)
	msg := &server.RepoResult{
		Type: "repo:result", RequestID: "editor",
		Result: &protocol.RepoBaseline{Kind: "baseline", Root: &root, Content: &content},
	}
	full, err := server.Encode(msg)
	if err != nil {
		t.Fatal(err)
	}
	for _, limit := range []int{len(full), len(full) - 1} {
		data, err := encode(msg, limit)
		if err != nil || len(data) > limit {
			t.Fatalf("length %d, limit %d, error %v", len(data), limit, err)
		}
		decoded, err := server.Decode(data)
		if err != nil {
			t.Fatal(err)
		}
		reply := decoded.(*server.RepoResult)
		got := reply.Result.(*protocol.RepoBaseline)
		if reply.RequestID != msg.RequestID || got.Root == nil || *got.Root != root || (got.Content != nil) != (limit == len(full)) {
			t.Fatalf("unexpected baseline for budget %d", limit)
		}
	}
}
