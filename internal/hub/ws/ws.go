// Package ws is the WebSocket lifecycle of the hub on /_relay. It ports
// apps/relay/src/ws-server.ts and wire-connections.ts, plus the dispatch
// frame of message-router.ts.
//
// Every frame is a binary seal frame, see internal/seal. A text frame
// closes the socket. Channel H, byte 0, runs between browser and hub.
// Channel N, byte 1, runs between a paired device and the machine. The hub
// never decodes N.
//
// One connection goes through these steps:
//
//  1. Admission. Only on /_relay, only from an allowed Origin. Over the
//     cap of sockets that wait in the hub handshake, or over the
//     connection cap, the request gets HTTP 503 and is never upgraded or
//     registered.
//  2. Upgrade. No compression. Until the hub confirm verified, an inbound
//     frame is at most a hub hello plus a small margin. Then MaxFrame.
//  3. Hub handshake. The first frame must be a hub mode hello on H. The
//     browser confirms first with a key derived from AUTH_TOKEN, within
//     the auth timeout. A confirm that does not verify gets a plaintext
//     alert, then the socket closes. A socket that fails here gives back
//     both slots before its close handshake, and the peer gets CloseGrace
//     to answer the close. No limit keys on the client address.
//  4. Welcome. The hub sends its confirm, then auth:success and server:info
//     sealed on H, then opens the machine's sealed endpoint.
//  5. Routing. H carries hub messages only: ping, dictation and
//     hub:request. Every N frame goes to the sealed endpoint as it is. Both
//     go through the connection's serial queue, so they keep arrival
//     order. A slow hub request moves on to the socket's slow lane, so it
//     never holds up ping or dictation.
//  6. Close. Queued work drains, the access log gets a line and the
//     connection leaves the registry. Its dictation ends, then the sealed
//     endpoint releases it.
//
// Every frame touches the idle clock and counts against the rate limit.
// All frames to the browser, hub replies and node frames alike, go through
// one bounded queue per connection and one writer goroutine. The writer
// seals H messages right before it writes them, so sequence order is wire
// order whatever goroutine sent them.
package ws

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/coder/websocket"

	"tmuxde/internal/hub/accesslog"
	"tmuxde/internal/hub/admit"
	"tmuxde/internal/hub/conns"
	"tmuxde/internal/hub/dictation"
	"tmuxde/internal/node"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

// Path is the only path that upgrades.
const Path = "/_relay"

// ServerVersion goes out in auth:success. The relay never bumped it, so
// it says nothing about what a server can do. The features list does.
const ServerVersion = "1.0.0"

// Limits and timeouts. Options can change most of them.
const (
	// MaxFrame caps one inbound frame once the hub confirm verified: the
	// client to server plaintext limit plus the seal overhead. A bigger one
	// closes with 1009.
	MaxFrame = seal.MaxC2SPlaintext + seal.Overhead
	// hubHelloFrame is the size of a hub mode hello frame.
	hubHelloFrame = seal.HeaderSize + 1 + seal.PublicKeySize
	// maxHandshakeFrame caps one inbound frame until the hub confirm
	// verified: a hub hello plus a small margin. The browser confirm is
	// smaller. A bigger frame closes with 1009, so a socket that has not
	// proved the token never makes the hub read a large frame.
	maxHandshakeFrame = hubHelloFrame + 256
	// QueueSize is how many messages wait for one browser before senders
	// block.
	QueueSize = 256
	// SlowLaneSize is how many slow hub requests wait on one socket. One
	// more answers BUSY.
	SlowLaneSize = 8

	// DefaultAuthTimeout bounds the hub handshake. Hello to confirm takes
	// about two round trips, so a short wait keeps sockets that never sign
	// in from holding a handshake slot for long.
	DefaultAuthTimeout  = 3 * time.Second
	DefaultPingInterval = 30 * time.Second
	DefaultIdleSweep    = 60 * time.Second
	DefaultCloseGrace   = 250 * time.Millisecond
	DefaultWriteTimeout = 30 * time.Second
	DefaultDrainTimeout = 10 * time.Second
	DefaultRateLimit    = 100
	DefaultRateWindow   = time.Second

	// DefaultMaxHandshakes caps the sockets that wait in the hub handshake
	// at once. Each hello costs the hub one encapsulation, so this bounds
	// the key work in flight. It leaves most of the connection cap to
	// sockets that authenticated.
	DefaultMaxHandshakes = 64
)

// FeatureDictation is added to the features while dictation is available.
const FeatureDictation = "dictation"

// features are the message types this server understands beyond the
// original protocol. A browser that does not see one falls back to the
// older form.
var features = []string{"repo:request", "repo:history", "file:upload:ack", "file:upload:1gib", "window:step", "pane:step", "repo:watch", "repo:graph", "terminal:search", "terminal:preview", "repo:search", "file:rename:no-replace", "repo:mutate", "repo:content-search", "repo:roots", "repo:baseline", "repo:workspace", "terminal:focus"}

// Features returns the auth:success features list.
func Features(dictation bool) []string {
	out := slices.Clone(features)
	if dictation {
		out = append(out, FeatureDictation)
	}
	return out
}

// Codes of the error message. The hub sends them on H.
const (
	CodeRateLimited    = "RATE_LIMITED"
	CodeInvalidMessage = "INVALID_MESSAGE"
	// CodeMachineRequired answers a node message on a socket without a
	// machine, such as machine=hub.
	CodeMachineRequired = "MACHINE_REQUIRED"
	// CodeWrongChannel answers a node message sent on H. Node messages
	// travel sealed on N.
	CodeWrongChannel = "WRONG_CHANNEL"
	// CodeHandlerError is what a sealed endpoint sends on N when its node
	// fails a message. The hub itself never sends it.
	CodeHandlerError = "HANDLER_ERROR"
)

// Close reasons and fixed reply texts. The browser shows some of them.
const (
	// reasonServerFull answers HTTP 503 over the connection cap.
	reasonServerFull = "Server at capacity"
	// reasonHandshakesFull answers HTTP 503 over the handshake cap.
	reasonHandshakesFull = "Too many connections waiting to sign in"
	reasonIdle           = "Idle timeout"
	reasonShutdown       = "Server shutting down"
	reasonInternal       = "Internal error"
	reasonAuthTimeout    = "Authentication timeout"
	reasonBinaryOnly     = "Binary frames only"
	reasonProtocol       = "Protocol error"
	reasonHandshake      = "Handshake failed"
	reasonMachineEnd     = "Machine connection ended"

	textRateLimited     = "Too many messages"
	textMachineRequired = "Select a machine"
	textWrongChannel    = "Node messages travel sealed on the node channel"

	textUnsupported = "Operation not supported"
	textBusy        = "Too many requests waiting"
	textInternal    = "Request failed"
	textTooLarge    = "Result too large"
)

// ErrClosed is returned by a sink once its connection is gone.
var ErrClosed = errors.New("ws: connection closed")

// Target binds one browser socket to one machine for its whole lifetime.
// An Info without uptime gets the hub uptime, see Options.Uptime.
type Target struct {
	// Node is the machine's sealed endpoint. N frames go to it as they
	// are. Nil means a socket without a machine, such as machine=hub,
	// which carries H only.
	Node     node.Sealed
	Info     server.ServerInfo
	Features []string
}

// Options configure New. Token and either Node or Resolve are required.
// Other zero values pick the defaults, except IdleTimeout, where zero
// disables the reaper.
type Options struct {
	// Token is AUTH_TOKEN. The hub handshake key comes from it.
	Token string
	// Origins are the allowed browser origins, in the form config stores
	// them. An Origin header must match one exactly. Empty allows every
	// origin. A request without Origin is always allowed.
	Origins []string
	// DefaultPath goes out as server:info defaultPath. See DefaultPath.
	DefaultPath string
	// Node is the sealed endpoint every socket uses when Resolve is nil.
	Node node.Sealed
	// Resolve selects a machine after the hub handshake. It gets the
	// machine query parameter.
	Resolve func(string) (Target, error)
	// AccessLog records connects and disconnects. Nil records nothing.
	AccessLog *accesslog.Logger
	// Dictation is the speech service bridge. A connection takes a
	// session from it on its first dictation message. Nil means a bridge
	// without a service, so every start answers UNAVAILABLE. The caller
	// runs its probe.
	Dictation *dictation.Bridge
	// DictationAvailable reports whether auth:success offers dictation.
	// It is asked once per login. Nil means Dictation.Available.
	DictationAvailable func() bool
	// Ops answer hub:request, keyed by operation name. An operation
	// without an entry answers UNSUPPORTED. Only a socket whose hub
	// handshake verified ever reaches them.
	Ops map[string]Op
	// Logger gets connection records. Nil means slog.Default().
	Logger *slog.Logger

	// IdleTimeout closes a connection with no inbound frame for this
	// long. Zero or less disables it.
	IdleTimeout time.Duration
	// IdleSweep is how often idle connections are looked for.
	IdleSweep time.Duration
	// AuthTimeout is how long a new connection has to finish the hub
	// handshake.
	AuthTimeout time.Duration
	// PingInterval is the liveness tick. A ping without a pong by the next
	// tick drops the connection.
	PingInterval time.Duration
	// CloseGrace is how long Shutdown waits for close handshakes before it
	// drops the sockets. A socket that fails before it signs in gets the
	// same wait.
	CloseGrace time.Duration
	// WriteTimeout bounds one frame write. A browser that takes longer is
	// dropped.
	WriteTimeout time.Duration
	// DrainTimeout bounds how long a closed connection waits for its queued
	// work.
	DrainTimeout time.Duration
	// RateLimit is how many frames one connection may send per RateWindow,
	// handshake frames included.
	RateLimit int
	// RateWindow is the fixed rate limit window.
	RateWindow time.Duration
	// Wait pauses the reader while an N frame past the rate limit is held.
	// Defaults to time.Sleep. Tests swap it for a fake clock step.
	Wait func(time.Duration)
	// MaxConns is the connection cap. Zero means the conns default.
	MaxConns int
	// MaxHandshakes caps the sockets that wait in the hub handshake at
	// once.
	MaxHandshakes int

	// Now is the clock. Nil means time.Now.
	Now func() time.Time
	// Hostname is server:info hostname. Nil means os.Hostname.
	Hostname func() string
	// Uptime is server:info uptime, the system uptime of the hub in
	// seconds. It goes to every target whose Info leaves it at zero. Nil
	// means /proc/uptime.
	Uptime func() float64
}

// Op is one hub:request operation.
type Op struct {
	// Run answers one request. Return a *server.HubError to send its code
	// and message. Any other error is logged and answers INTERNAL with a
	// fixed message, so no detail of a failure reaches the browser. ctx
	// ends when the socket closes.
	Run func(ctx context.Context, req *client.HubRequest) (*server.HubOutcome, error)
	// Slow runs the operation in the socket's slow lane: one at a time, in
	// arrival order, beside the connection queue. Use it for work that
	// waits on the network or other processes.
	Slow bool
}

// Server serves /_relay. Create it with New, mount it on Path and call
// Shutdown before the process exits.
type Server struct {
	opts Options
	log  *slog.Logger
	reg  *conns.Registry
	// handshakes caps the sockets between admission and the end of the
	// hub handshake.
	handshakes *admit.Gate
	// psk is psk_hub, derived from Token once.
	psk []byte

	mu       sync.Mutex
	closed   bool
	sockets  map[*socket]struct{}
	reaping  bool
	stop     chan struct{}
	handlers sync.WaitGroup // one per upgrade in progress or open socket
	reaper   sync.WaitGroup
}

// New returns a server. It starts nothing until the first request.
func New(opts Options) (*Server, error) {
	if opts.Token == "" {
		return nil, errors.New("ws: token is required")
	}
	if opts.Node == nil && opts.Resolve == nil {
		return nil, errors.New("ws: node is required")
	}
	psk, err := seal.HubPSK(opts.Token)
	if err != nil {
		return nil, fmt.Errorf("ws: hub key: %w", err)
	}
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	if opts.Dictation == nil {
		opts.Dictation = dictation.New(dictation.Options{Logger: opts.Logger})
	}
	if opts.DictationAvailable == nil {
		opts.DictationAvailable = opts.Dictation.Available
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Wait == nil {
		opts.Wait = time.Sleep
	}
	if opts.Hostname == nil {
		opts.Hostname = hostname
	}
	if opts.Uptime == nil {
		opts.Uptime = systemUptime
	}
	setDefault(&opts.IdleSweep, DefaultIdleSweep)
	setDefault(&opts.AuthTimeout, DefaultAuthTimeout)
	setDefault(&opts.PingInterval, DefaultPingInterval)
	setDefault(&opts.CloseGrace, DefaultCloseGrace)
	setDefault(&opts.WriteTimeout, DefaultWriteTimeout)
	setDefault(&opts.DrainTimeout, DefaultDrainTimeout)
	setDefault(&opts.RateWindow, DefaultRateWindow)
	setDefault(&opts.RateLimit, DefaultRateLimit)
	setDefault(&opts.MaxHandshakes, DefaultMaxHandshakes)
	opts.Origins = slices.Clone(opts.Origins)
	opts.Ops = maps.Clone(opts.Ops)

	return &Server{
		opts:       opts,
		log:        opts.Logger,
		handshakes: admit.NewGate(opts.MaxHandshakes),
		psk:        psk,
		reg: conns.New(conns.Options{
			Logger:   opts.Logger,
			Now:      opts.Now,
			MaxConns: opts.MaxConns,
		}),
		sockets: map[*socket]struct{}{},
		stop:    make(chan struct{}),
	}, nil
}

func setDefault[T time.Duration | int](v *T, def T) {
	if *v <= 0 {
		*v = def
	}
}

// Conns is the registry of open connections.
func (s *Server) Conns() *conns.Registry {
	return s.reg
}

// ServeHTTP upgrades a request for Path. The origin check comes first and
// answers 403 "Forbidden origin" without an upgrade. After Shutdown, over
// the handshake cap or over the connection cap it answers 503 with the
// reason, also without an upgrade. It returns when the connection has
// ended.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != Path {
		writeText(w, http.StatusNotFound, "Not found")
		return
	}
	if origin := r.Header.Get("Origin"); !s.originAllowed(origin) {
		s.log.Warn("rejected upgrade: origin not allowed", "origin", origin)
		writeText(w, http.StatusForbidden, "Forbidden origin")
		return
	}
	if !s.begin() {
		writeText(w, http.StatusServiceUnavailable, reasonShutdown)
		return
	}
	defer s.handlers.Done()

	k, refused := s.admitSocket(r)
	if k == nil {
		writeText(w, http.StatusServiceUnavailable, refused)
		return
	}
	hw := &admit.HijackWriter{ResponseWriter: w}
	c, err := websocket.Accept(hw, r, &websocket.AcceptOptions{
		// The origin is checked above, against the configured list only.
		InsecureSkipVerify: true,
		CompressionMode:    websocket.CompressionDisabled,
	})
	if err != nil {
		// Accept has answered the request.
		k.abandon()
		s.log.Debug("upgrade failed", "error", err)
		return
	}
	// readConfirm raises the limit to MaxFrame.
	c.SetReadLimit(maxHandshakeFrame)
	k.ws, k.raw = c, hw.Conn
	k.machineID = r.URL.Query().Get("machine")
	if !s.track(k) {
		// Shutdown ran between the upgrade and track, so its close and
		// terminate loops never saw this socket. Give the peer the same grace
		// they would have, then drop it. A silent peer must not hold the
		// handler, and with it Shutdown, for the library's handshake timeout.
		k.abandon()
		k.closeWithin(s.opts.CloseGrace, websocket.StatusGoingAway, reasonShutdown)
		return
	}
	defer s.untrack(k)
	k.run()
}

// admitSocket takes a handshake slot and a registry slot for a new socket
// before the upgrade. A refused request gets no socket and the reason for
// its 503. So a refusal costs no upgrade and no close handshake.
func (s *Server) admitSocket(r *http.Request) (*socket, string) {
	addr := admit.ClientAddr(r)
	// A socket holds a handshake slot until its hub handshake ends, so
	// sockets that never sign in cannot fill the connection cap.
	release, ok := s.handshakes.Enter()
	if !ok {
		s.log.Warn("rejected connection", "remoteAddr", addr, "reason", reasonHandshakesFull)
		return nil, reasonHandshakesFull
	}
	k := newSocket(s, addr, r.UserAgent())
	k.handshakeDone = release
	c, err := s.reg.Add(addr, r.UserAgent(), k.registrySend)
	if err != nil {
		release()
		s.log.Warn("rejected connection", "remoteAddr", addr, "reason", reasonServerFull)
		return nil, reasonServerFull
	}
	k.conn = c
	k.log = s.log.With("conn", c.ID())
	return k, ""
}

// originAllowed mirrors isOriginAllowed in ws-server.ts.
func (s *Server) originAllowed(origin string) bool {
	return origin == "" || len(s.opts.Origins) == 0 || slices.Contains(s.opts.Origins, origin)
}

// begin counts a new upgrade and starts the idle reaper on first use. It
// reports false after Shutdown.
func (s *Server) begin() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false
	}
	s.handlers.Add(1)
	if !s.reaping && s.opts.IdleTimeout > 0 {
		s.reaping = true
		s.reaper.Add(1)
		go s.reap()
	}
	return true
}

func (s *Server) track(k *socket) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false
	}
	s.sockets[k] = struct{}{}
	return true
}

func (s *Server) untrack(k *socket) {
	s.mu.Lock()
	delete(s.sockets, k)
	s.mu.Unlock()
}

func (s *Server) openSockets() []*socket {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Collect(maps.Keys(s.sockets))
}

// reap closes idle connections every IdleSweep until Shutdown.
func (s *Server) reap() {
	defer s.reaper.Done()
	t := time.NewTicker(s.opts.IdleSweep)
	defer t.Stop()
	for {
		select {
		case <-s.stop:
			return
		case <-t.C:
		}
		for _, c := range s.reg.IdleCandidates(s.opts.Now(), s.opts.IdleTimeout) {
			s.log.Info("closing idle connection", "conn", c.ID())
			c.Close(int(websocket.StatusNormalClosure), reasonIdle)
		}
	}
}

// Shutdown refuses new upgrades and closes every socket with 1001 "Server
// shutting down". Sockets still open after CloseGrace are dropped without
// a handshake, so one wedged browser cannot hold the exit. It then waits
// until every connection has finished its close path, or until ctx ends.
func (s *Server) Shutdown(ctx context.Context) error {
	s.mu.Lock()
	if !s.closed {
		s.closed = true
		close(s.stop)
	}
	s.mu.Unlock()

	for _, k := range s.openSockets() {
		k.closeAsync(websocket.StatusGoingAway, reasonShutdown)
	}
	done := make(chan struct{})
	go func() {
		s.handlers.Wait()
		s.reaper.Wait()
		close(done)
	}()

	grace := time.NewTimer(s.opts.CloseGrace)
	defer grace.Stop()
	select {
	case <-done:
		return nil
	case <-grace.C:
	case <-ctx.Done():
	}
	for _, k := range s.openSockets() {
		k.terminate()
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// DefaultPath is where the file browser opens: the first allowed path,
// else home, else /. Like path.resolve in the relay, it is absolute and
// clean.
func DefaultPath(allowed []string, home string) string {
	p := "/"
	switch {
	case len(allowed) > 0 && allowed[0] != "":
		p = allowed[0]
	case home != "":
		p = home
	}
	if abs, err := filepath.Abs(p); err == nil {
		return abs
	}
	return filepath.Clean(p)
}

func hostname() string {
	name, err := os.Hostname()
	if err != nil {
		return ""
	}
	return name
}

func writeText(w http.ResponseWriter, code int, body string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(code)
	_, _ = io.WriteString(w, body)
}
