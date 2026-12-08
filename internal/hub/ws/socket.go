package ws

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"tmuxde/internal/hub/accesslog"
	"tmuxde/internal/hub/conns"
	"tmuxde/internal/hub/dictation"
	"tmuxde/internal/node"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

// phase is where a socket is in the hub handshake.
type phase int

const (
	// phaseHello waits for the hub hello. The auth timer runs.
	phaseHello phase = iota
	// phaseConfirm waits for the browser confirm. The auth timer runs.
	phaseConfirm
	// phaseAuthing checks the confirm and welcomes. The timer is stopped.
	phaseAuthing
	// phaseAuthed routes frames.
	phaseAuthed
	// phaseFailed drops frames until the socket has closed.
	phaseFailed
)

// outbound is one item of the outbound queue: a frame to write, an H
// message the writer seals first, or a close that runs after everything
// queued before it is written.
type outbound struct {
	// data is a whole frame, or with hub set the plaintext of an H message.
	data []byte
	// hub marks data as an H plaintext. The writer seals it right before
	// the write.
	hub bool
	// wireType names an H message for logs. Frames have none.
	wireType string
	close    *closeFrame
}

type closeFrame struct {
	code   websocket.StatusCode
	reason string
}

// socket is one upgraded WebSocket and its goroutines: the reader, which
// is the ServeHTTP goroutine, the writer and, after auth, the liveness
// ticker and for a remote machine the link watcher.
type socket struct {
	node      node.Sealed
	machineID string
	srv       *Server
	ws        *websocket.Conn
	raw       net.Conn
	addr      string
	ua        string
	log       *slog.Logger

	// conn is set by admitSocket once the registry admits the socket,
	// before the upgrade.
	conn    *conns.Conn
	limiter rateLimiter
	// handshakeDone gives back the handshake slot. It is set by
	// admitSocket and is safe to call more than once.
	handshakeDone func()

	// hello is the hub handshake responder between hello and confirm. Only
	// the reader touches it, and finish once the reader is done.
	hello *seal.Responder
	// hub is the H session once the confirm verified. The writer seals with
	// it, the reader opens with it.
	hub atomic.Pointer[seal.Session]

	out       chan outbound
	done      chan struct{} // closed once nothing more can be written
	doneOnce  sync.Once
	closeOnce sync.Once
	// closing is set when the close handshake starts. Writes and pings
	// fail from then on, and that is no reason to drop the socket.
	closing atomic.Bool
	// workers are the writer, liveness and the machine link watcher. Each
	// one returns once done is closed.
	workers sync.WaitGroup

	mu        sync.Mutex
	phase     phase
	authTimer *time.Timer
	finished  bool

	// dictMu guards the dictation slot. The session is made on the first
	// dictation message. Once the connection is removed the slot is
	// closed and stays empty.
	dictMu     sync.Mutex
	dict       *dictation.Session
	dictClosed bool

	// slowMu guards the slow lane: a queue and one worker for slow hub
	// requests, started on first use. finish closes it and waits for the
	// worker after cancelling slowCtx.
	slowMu     sync.Mutex
	slowJobs   chan func(context.Context)
	slowClosed bool
	slowWG     sync.WaitGroup
	slowCtx    context.Context
	slowCancel context.CancelFunc
}

// newSocket returns a socket before its upgrade. ServeHTTP sets ws and raw
// once Accept succeeded.
func newSocket(s *Server, addr, ua string) *socket {
	slowCtx, slowCancel := context.WithCancel(context.Background())
	k := &socket{
		srv:     s,
		node:    s.opts.Node,
		addr:    addr,
		ua:      ua,
		log:     s.log.With("remoteAddr", addr),
		limiter: rateLimiter{limit: s.opts.RateLimit, window: s.opts.RateWindow, start: s.opts.Now()},
		out:     make(chan outbound, QueueSize),
		done:    make(chan struct{}),
	}
	k.slowCtx, k.slowCancel = slowCtx, slowCancel
	return k
}

// run serves an admitted and upgraded socket until it closes and then runs
// the close path.
func (k *socket) run() {
	k.log.Debug("connection open", "remoteAddr", k.conn.RemoteAddr())
	k.conn.SetCloser(func(code int, reason string) {
		k.closeAsync(websocket.StatusCode(code), reason)
	})

	k.workers.Add(1)
	go k.writeLoop()
	k.mu.Lock()
	k.authTimer = time.AfterFunc(k.srv.opts.AuthTimeout, k.authTimedOut)
	k.mu.Unlock()

	err := k.readLoop()
	k.finish(err)
}

// abandon gives back the handshake slot and the registry slot of a socket
// that never signed in. Both go back before any close handshake, so a peer
// that never answers the close holds neither. Calling it again does
// nothing.
func (k *socket) abandon() {
	k.leaveHandshake()
	k.srv.reg.Remove(k.conn.ID())
}

// readLoop reads frames until the socket fails or closes.
func (k *socket) readLoop() error {
	for {
		typ, data, err := k.ws.Read(context.Background())
		if err != nil {
			return err
		}
		k.conn.Touch()
		k.handleFrame(typ, data)
	}
}

// finish is the close path, in the relay's order: stop the timer, mark the
// connection closing, drain its queue, log the disconnect and remove it.
// Removal runs the OnClose hooks, which release the node side. The
// handshake state and the H keys are wiped last. A socket that never
// signed in has no queued work or hooks, so it leaves the registry first
// and its close handshake gets CloseGrace.
func (k *socket) finish(readErr error) {
	k.mu.Lock()
	if k.authTimer != nil {
		k.authTimer.Stop()
	}
	k.mu.Unlock()
	k.leaveHandshake()

	if k.conn.Authenticated() {
		// Completes the close handshake, or waits for one already running.
		k.closeSync(websocket.StatusNormalClosure, "")
	} else {
		k.abandon()
		k.closeWithin(k.srv.opts.CloseGrace, websocket.StatusNormalClosure, "")
	}
	k.mu.Lock()
	k.finished = true
	k.mu.Unlock()
	k.stop()
	k.slowCancel()
	k.workers.Wait()

	k.conn.SetClosing()
	ctx, cancel := context.WithTimeout(context.Background(), k.srv.opts.DrainTimeout)
	if err := k.conn.Drain(ctx); err != nil {
		k.log.Warn("queued work did not finish before removal", "error", err)
	}
	cancel()
	k.closeSlowLane()

	if k.conn.Authenticated() {
		now := k.srv.opts.Now()
		k.srv.opts.AccessLog.Record(accesslog.Event{
			At:        now,
			Kind:      accesslog.Disconnected,
			Transport: accesslog.Transport(k.conn.RemoteAddr()),
			Seconds:   int(math.Round(now.Sub(k.conn.ConnectedAt()).Seconds())),
		})
	}
	k.srv.reg.Remove(k.conn.ID())
	k.log.Info("connection closed", "code", int(websocket.CloseStatus(readErr)))

	if k.hello != nil {
		k.hello.Close()
		k.hello = nil
	}
	if sess := k.hub.Load(); sess != nil {
		sess.Close()
	}
}

// writeLoop writes queued items one at a time until the socket closes. It
// is the only goroutine that seals on H. A write that takes longer than
// WriteTimeout drops the socket.
func (k *socket) writeLoop() {
	defer k.workers.Done()
	// Nothing can be written after this returns, so senders must not wait.
	defer k.stop()
	for {
		var f outbound
		select {
		case <-k.done:
			return
		case f = <-k.out:
		}
		if f.close != nil {
			k.closeQueued(f.close.code, f.close.reason)
			return
		}
		data := f.data
		if f.hub {
			sess := k.hub.Load()
			if sess == nil {
				k.log.Error("hub message without hub keys, dropping socket", "type", f.wireType)
				k.terminate()
				return
			}
			sealed, err := sess.Seal(f.data)
			if err != nil {
				k.log.Error("seal failed, dropping socket", "type", f.wireType, "error", err)
				k.terminate()
				return
			}
			data = sealed
		}
		ctx, cancel := context.WithTimeout(context.Background(), k.srv.opts.WriteTimeout)
		err := k.ws.Write(ctx, websocket.MessageBinary, data)
		cancel()
		if err != nil {
			if !k.closing.Load() {
				k.log.Debug("write failed, dropping socket", "size", len(data), "error", err)
				k.terminate()
			}
			return
		}
	}
}

// keepAlive pings every PingInterval. A ping without a pong by the next
// tick drops the socket. Pongs do not count as activity.
func (k *socket) keepAlive() {
	defer k.workers.Done()
	interval := k.srv.opts.PingInterval
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-k.done:
			return
		case <-t.C:
		}
		ctx, cancel := context.WithTimeout(context.Background(), interval)
		err := k.ws.Ping(ctx)
		cancel()
		if err != nil {
			if !k.closing.Load() {
				k.log.Info("no pong, dropping socket", "error", err)
				k.terminate()
			}
			return
		}
	}
}

// send encodes msg and queues it on H. It blocks while the queue is full
// and returns ctx.Err() when ctx ends first, or ErrClosed once nothing more
// can be written. Encoding here, not in the writer, hands the caller the
// error for a message the browser would reject or that is too large to
// seal.
func (k *socket) send(ctx context.Context, msg server.Message) error {
	if msg == nil {
		return errors.New("ws: send nil message")
	}
	if k.hub.Load() == nil {
		return fmt.Errorf("ws: send %s before the hub handshake", msg.WireType())
	}
	data, err := server.Encode(msg)
	if err != nil {
		return fmt.Errorf("ws: encode %s: %w", msg.WireType(), err)
	}
	if len(data) > seal.MaxS2CPlaintext {
		return fmt.Errorf("ws: %s is %d bytes, %w of %d bytes", msg.WireType(), len(data), errTooLarge, seal.MaxS2CPlaintext)
	}
	return k.push(ctx, outbound{data: data, hub: true, wireType: msg.WireType()})
}

// errTooLarge is the error of send for a message above the plaintext
// limit.
var errTooLarge = errors.New("above the limit")

// sendFrame queues a whole frame as it is.
func (k *socket) sendFrame(ctx context.Context, frame []byte) error {
	return k.push(ctx, outbound{data: frame})
}

func (k *socket) push(ctx context.Context, f outbound) error {
	// A closed socket never takes more, even with room in the queue.
	select {
	case <-k.done:
		return ErrClosed
	default:
	}
	select {
	case k.out <- f:
		return nil
	case <-k.done:
		return ErrClosed
	case <-ctx.Done():
		return ctx.Err()
	}
}

// registrySend is the send function of the registry. Broadcasts such as
// settings:changed go out on H. It blocks while the queue is full. The
// writer drains it or drops the socket within WriteTimeout, so the wait is
// bounded.
func (k *socket) registrySend(msg server.Message) error {
	return k.send(context.Background(), msg)
}

// reply sends a hub reply from the reader or a timer. A closed socket is
// not worth a log line.
func (k *socket) reply(msg server.Message) {
	if err := k.send(context.Background(), msg); err != nil && !errors.Is(err, ErrClosed) {
		k.log.Error("reply failed", "type", msg.WireType(), "error", err)
	}
}

// replyThenClose queues msg and then a close, so the browser reads msg
// before the close frame.
func (k *socket) replyThenClose(msg server.Message, code websocket.StatusCode, reason string) {
	k.reply(msg)
	k.queueClose(code, reason)
}

// queueClose queues a close behind everything already queued.
func (k *socket) queueClose(code websocket.StatusCode, reason string) {
	if err := k.push(context.Background(), outbound{close: &closeFrame{code, reason}}); err != nil {
		// The socket is closing already.
		k.log.Debug("close not queued", "error", err)
	}
}

// fail stops routing and closes behind everything already queued.
func (k *socket) fail(code websocket.StatusCode, reason string) {
	k.setPhase(phaseFailed)
	k.queueClose(code, reason)
}

// failAlert sends a plaintext alert on H and closes. Alerts are valid only
// before the hub keys exist.
func (k *socket) failAlert(alert seal.Alert) {
	k.setPhase(phaseFailed)
	if err := k.sendFrame(context.Background(), seal.AlertFrame(seal.ChannelHub, alert)); err != nil {
		k.log.Debug("alert not queued", "error", err)
	}
	k.queueClose(websocket.StatusPolicyViolation, reasonHandshake)
}

// closeSync runs the close handshake once. A second caller waits for the
// first. The handshake ends within a few seconds even when the peer never
// answers.
func (k *socket) closeSync(code websocket.StatusCode, reason string) {
	k.closeOnce.Do(func() {
		k.closing.Store(true)
		// net.ErrClosed means the peer closed first. Nothing failed.
		if err := k.ws.Close(code, reason); err != nil && !errors.Is(err, net.ErrClosed) {
			k.log.Debug("close handshake failed", "error", err)
		}
	})
}

// closeQueued runs a close that the writer took from the queue. A socket
// that never signed in gives back its slots first and its peer gets
// CloseGrace to answer, so a peer that never answers holds no slot and no
// writer for seconds. A signed in socket gets the full close handshake.
func (k *socket) closeQueued(code websocket.StatusCode, reason string) {
	if k.conn.Authenticated() {
		k.closeSync(code, reason)
		return
	}
	k.abandon()
	k.closeWithin(k.srv.opts.CloseGrace, code, reason)
}

// closeAsync starts the close handshake and returns at once. It is the
// registry closer, so it must not block.
func (k *socket) closeAsync(code websocket.StatusCode, reason string) {
	k.mu.Lock()
	finished := k.finished
	k.mu.Unlock()
	if !finished {
		go k.closeSync(code, reason)
	}
}

// closeWithin runs the close handshake and drops the socket when the peer
// has not answered within grace.
func (k *socket) closeWithin(grace time.Duration, code websocket.StatusCode, reason string) {
	done := make(chan struct{})
	go func() {
		k.closeSync(code, reason)
		close(done)
	}()
	timer := time.NewTimer(grace)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
		k.terminate()
		<-done
	}
}

// terminate drops the TCP connection without a handshake. Every goroutine
// blocked on the socket returns.
func (k *socket) terminate() {
	if k.raw != nil {
		k.raw.Close()
		return
	}
	go k.ws.CloseNow()
}

// stop ends writing. Queued items are dropped and blocked senders get
// ErrClosed.
func (k *socket) stop() {
	k.doneOnce.Do(func() { close(k.done) })
}

func (k *socket) getPhase() phase {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.phase
}

func (k *socket) setPhase(p phase) {
	k.mu.Lock()
	k.phase = p
	k.mu.Unlock()
	if p >= phaseAuthing {
		k.leaveHandshake()
	}
}

// leaveHandshake gives back the handshake slot once the socket is past the
// hub handshake, whatever the outcome.
func (k *socket) leaveHandshake() {
	if k.handshakeDone != nil {
		k.handshakeDone()
	}
}

// advance moves from one phase to the next and reports whether the socket
// was still in from. The auth timer may have failed it meanwhile.
func (k *socket) advance(from, to phase) bool {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.phase != from {
		return false
	}
	k.phase = to
	return true
}

// rateLimiter is the relay's fixed window: the window restarts on the
// first frame at least window after the last start. Only the reader uses
// it.
type rateLimiter struct {
	limit  int
	window time.Duration
	count  int
	start  time.Time
}

func (r *rateLimiter) allow(now time.Time) bool {
	if now.Sub(r.start) >= r.window {
		r.count = 0
		r.start = now
	}
	r.count++
	return r.count <= r.limit
}
