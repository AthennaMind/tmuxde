package machine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"tmuxde/internal/hub/admit"
	"tmuxde/internal/hub/auth"
	"tmuxde/internal/node"
	"tmuxde/internal/seal"
)

// Close reasons on the control link. Agents log them.
const (
	reasonHandshake  = "Handshake failed"
	reasonCredential = "Machine credential rejected"
	reasonBinary     = "Binary frames only"
	// reasonReplaced closes a link once a newer link for the same machine
	// passed the token check. Two agents that share one credential see it
	// in turn.
	reasonReplaced = "Replaced by a newer link for this machine"
	reasonClosed   = "Hub shutting down"
)

// Hub manages live agents. Local node remains optional.
type Hub struct {
	Dir string
	// Local is the sealed endpoint of the hub's own node, or nil. GET /file
	// reads it by file ID when it is also node.SealedFiles.
	Local     node.Sealed
	LocalInfo Info
	// Logger reports agent links and refused handshakes. Nil logs nothing.
	Logger *slog.Logger
	// key is the hub key H. Agents pin its public half. It is read once at
	// start: a rotated key takes effect after a restart.
	key *seal.PrivateKey
	// pending caps the control sockets that wait in their handshake. See
	// limit.go.
	pending *admit.Gate
	mu      sync.Mutex
	links   map[string]*link
	// tickets maps the SHA-256 of a stream ticket to its waiting open.
	tickets map[[sha256.Size]byte]*pending
	// outdated holds machines whose agent spoke an older protocol, by
	// machine ID, with the time it last tried. Update state names them.
	outdated map[string]time.Time
	closed   bool
}

type link struct {
	hub    *Hub
	record Record
	info   Info
	ws     *websocket.Conn
	// raw is the connection under ws. Closing it drops the link at once.
	raw net.Conn
	// addr is the client address, for logs.
	addr string
	// sess seals the control link. Its exporter keys update streams.
	sess *seal.Session
	// ctx ends with the link. Streams, invitations and browser sockets of
	// the machine watch it.
	ctx    context.Context
	cancel context.CancelFunc
	slots  chan struct{}
}

// end ends the link: the context first, so nothing new reaches it and its
// streams end, then the socket. The agent gets code and reason, and
// closeGrace to answer them.
func (l *link) end(code websocket.StatusCode, reason string) {
	l.cancel()
	admit.CloseWithin(l.ws, l.raw, closeGrace, code, reason)
}

// pending is one invitation waiting for its stream upgrade.
type pending struct {
	link *link
	ch   chan *stream
}

type stream struct {
	ws *websocket.Conn
	// ticket keys an update stream together with the control exporter.
	ticket string
	done   chan struct{}
	once   sync.Once
}

func (s *stream) close() {
	s.once.Do(func() {
		s.ws.CloseNow()
		close(s.done)
	})
}

// NewHub returns a hub for the registry in dir. key is the hub key from
// the trust store in the same dir. Agents refuse a hub without it.
func NewHub(dir string, key *seal.PrivateKey) *Hub {
	return &Hub{
		Dir:      dir,
		key:      key,
		pending:  newHandshakeGate(),
		links:    make(map[string]*link),
		tickets:  make(map[[sha256.Size]byte]*pending),
		outdated: make(map[string]time.Time),
	}
}

func (h *Hub) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closed = true
	for _, l := range h.links {
		l.cancel()
		l.ws.CloseNow()
	}
}

func (h *Hub) log() *slog.Logger {
	if h.Logger == nil {
		return slog.New(slog.DiscardHandler)
	}
	return h.Logger
}

func (h *Hub) record(token string) (Record, error) {
	records, err := Records(h.Dir)
	if err != nil {
		return Record{}, err
	}
	hash := tokenHash(token)
	for _, r := range records {
		if !r.Revoked && auth.TokenEqual(hash, r.Hash) {
			return r, nil
		}
	}
	return Record{}, errors.New("invalid machine credential")
}

// current reports whether rec is still registered with the same
// credential and not revoked.
func (h *Hub) current(rec Record) bool {
	records, err := Records(h.Dir)
	return err == nil && registered(records, rec)
}

func registered(records []Record, rec Record) bool {
	return slices.ContainsFunc(records, func(r Record) bool {
		return r.ID == rec.ID && !r.Revoked && r.Hash == rec.Hash
	})
}

// ServeHTTP serves agent admission and data sockets. Browsers read the
// inventory through the machines:list hub request on channel H.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.URL.Path != AgentPath && r.URL.Path != StreamPath {
		http.NotFound(w, r)
		return
	}
	// Agents never use browser origins. They send no bearer either: the
	// token travels sealed inside the control link, and a stream upgrade
	// carries its ticket only.
	if r.Header.Get("Origin") != "" {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	if r.URL.Path == StreamPath {
		h.acceptStream(w, r)
		return
	}
	h.serveControl(w, r)
}

// serveControl runs one control link. The upgrade is unauthenticated, so
// the handshake runs under a cap on waiting sockets, a short deadline and
// small frames until the token checks out. The handshake slot goes back
// before any close handshake, so a socket that fails and never answers
// the close holds no slot.
func (h *Hub) serveControl(w http.ResponseWriter, r *http.Request) {
	addr := admit.ClientAddr(r)
	release, ok := h.pending.Enter()
	if !ok {
		h.log().Debug("agent refused", "remoteAddr", addr, "error", "too many handshakes waiting")
		w.Header().Set("Retry-After", "5")
		http.Error(w, reasonPending, http.StatusServiceUnavailable)
		return
	}
	defer release()
	hw := &admit.HijackWriter{ResponseWriter: w}
	c, err := websocket.Accept(hw, r, nil)
	if err != nil {
		return
	}
	defer c.CloseNow()
	c.SetReadLimit(controlLimit)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	hs, stop := context.WithTimeout(ctx, handshakeTimeout)
	sess, rec, hi, err := h.handshake(hs, c)
	stop()
	release()
	if err != nil {
		var old *oldAgentError
		if errors.As(err, &old) {
			h.noteOutdated(r)
		}
		h.log().Warn("agent refused", "remoteAddr", addr, "error", err)
		var refused *refusal
		if errors.As(err, &refused) {
			admit.CloseWithin(c, hw.Conn, closeGrace, refused.code, refused.reason)
		}
		return
	}
	defer sess.Close()
	if len(hi.Info.Hostname) > 255 || len(hi.Info.DefaultPath) > 4096 || len(hi.Info.Version) > 128 || len(hi.Info.Platform) > 64 || len(hi.Info.Features) > 64 {
		admit.CloseWithin(c, hw.Conn, closeGrace, websocket.StatusPolicyViolation, "Invalid agent hello")
		return
	}
	if hi.Info.Features == nil {
		hi.Info.Features = []string{}
	}
	if hi.Info.Update != nil {
		component := hi.Info.Update
		if component.Kind != "agent" || len(component.Reason) > 512 || (component.Arch != "amd64" && component.Arch != "arm64") {
			admit.CloseWithin(c, hw.Conn, closeGrace, websocket.StatusPolicyViolation, "Invalid agent hello")
			return
		}
		component.ID = rec.ID
		component.Name = rec.Name
		component.Version = hi.Info.Version
		component.OS = hi.Info.Platform
		component.Online = true
		component.Eligible = false
		component.Available = ""
		component.Size = 0
	}
	hi.Info.ID = rec.ID
	hi.Info.Name = rec.Name
	hi.Info.Online = true
	l := &link{
		hub:    h,
		record: rec,
		info:   hi.Info,
		ws:     c,
		raw:    hw.Conn,
		addr:   addr,
		sess:   sess,
		ctx:    ctx,
		cancel: cancel,
		slots:  make(chan struct{}, maxStreams),
	}
	// The welcome goes out before the link is registered, so no invitation
	// can be sealed ahead of it.
	if err := writeSealed(ctx, c, sess, hello{Protocol: ProtocolVersion, Info: hi.Info}); err != nil {
		return
	}
	// A newer link that passed the token check replaces the old one in one
	// step under the lock: the machine never has two links, and never
	// none while a live one waits. The old context ends before the lock is
	// released, so a request that looked up the old link fails at once
	// instead of waiting on a dead agent. Nothing is replayed.
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		admit.CloseWithin(c, hw.Conn, closeGrace, websocket.StatusGoingAway, reasonClosed)
		return
	}
	old := h.links[rec.ID]
	if old != nil {
		old.cancel()
	}
	h.links[rec.ID] = l
	delete(h.outdated, rec.ID)
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		if h.links[rec.ID] == l {
			delete(h.links, rec.ID)
		}
		h.mu.Unlock()
		h.log().Info("agent disconnected", "machine", rec.ID)
	}()
	if old != nil {
		// After a half open drop this is the real agent coming back. When it
		// repeats, two agents share one credential, or a stolen one is in use.
		h.log().Warn("agent link replaced by a newer one", "machine", rec.ID, "name", rec.Name, "remoteAddr", addr, "previousAddr", old.addr)
		go old.end(websocket.StatusPolicyViolation, reasonReplaced)
	}
	h.log().Info("agent connected", "machine", rec.ID, "name", rec.Name, "remoteAddr", addr)
	go l.monitor()
	// Control socket accepts only WebSocket ping/pong after hello. The read
	// does not watch the link context: end sends its close frame after the
	// context ended. Every end of the link closes the socket too.
	_, _, _ = c.Read(r.Context())
}

// refusal is a failed control handshake together with the close the agent
// gets for it. serveControl sends that close once the handshake slot is
// back.
type refusal struct {
	code   websocket.StatusCode
	reason string
	err    error
}

func (e *refusal) Error() string { return e.err.Error() }

func (e *refusal) Unwrap() error { return e.err }

func refuse(code websocket.StatusCode, reason string, err error) (*seal.Session, Record, hello, error) {
	return nil, Record{}, hello{}, &refusal{code: code, reason: reason, err: err}
}

// handshake answers the control hello, checks the confirm, opens the
// agent hello and checks its token. A failure that owes the agent a close
// reason returns a *refusal and leaves the close to the caller. The hub
// sends an alert only before keys exist.
func (h *Hub) handshake(ctx context.Context, c *websocket.Conn) (*seal.Session, Record, hello, error) {
	typ, frame, err := c.Read(ctx)
	if err != nil {
		return nil, Record{}, hello{}, err
	}
	if typ != websocket.MessageBinary {
		// Agents before wire version 2 send a bearer and a JSON hello.
		var old hello
		if json.Unmarshal(frame, &old) == nil && old.Protocol != 0 {
			return refuse(websocket.StatusPolicyViolation, fmt.Sprintf("Agent protocol %d is not supported. Upgrade the agent and reissue its credential", old.Protocol), &oldAgentError{protocol: old.Protocol})
		}
		return refuse(websocket.StatusUnsupportedData, reasonBinary, errors.New("text frame"))
	}
	fail := func(alert seal.Alert, err error) (*seal.Session, Record, hello, error) {
		if werr := c.Write(ctx, websocket.MessageBinary, seal.AlertFrame(seal.ChannelControl, alert)); werr != nil {
			return nil, Record{}, hello{}, err
		}
		return refuse(websocket.StatusPolicyViolation, reasonHandshake, err)
	}
	if h.key == nil {
		return fail(seal.AlertHandshake, errors.New("hub key unavailable"))
	}
	resp, err := seal.NewControlResponder(h.key)
	if err != nil {
		return fail(seal.AlertHandshake, err)
	}
	defer resp.Close()
	reply, err := resp.ReadHello(frame)
	if err != nil {
		alert, ok := seal.AlertFor(err)
		if !ok {
			alert = seal.AlertHandshake
		}
		return fail(alert, err)
	}
	if err := c.Write(ctx, websocket.MessageBinary, reply); err != nil {
		return nil, Record{}, hello{}, err
	}
	// From here keys exist. Failures close without an alert.
	frame, err = readBinary(ctx, c)
	if err != nil {
		return nil, Record{}, hello{}, err
	}
	_, sess, err := resp.ReadConfirm(frame)
	if err != nil {
		return refuse(websocket.StatusPolicyViolation, reasonHandshake, err)
	}
	var hi agentHello
	if err := readSealed(ctx, c, sess, &hi); err != nil {
		sess.Close()
		return refuse(websocket.StatusPolicyViolation, reasonHandshake, err)
	}
	rec, err := h.record(hi.Token)
	hi.Token = ""
	if err != nil {
		sess.Close()
		return refuse(websocket.StatusPolicyViolation, reasonCredential, errors.New("invalid machine credential"))
	}
	if hi.Protocol != ProtocolVersion {
		sess.Close()
		return refuse(websocket.StatusPolicyViolation, fmt.Sprintf("Agent protocol %d is not supported, the hub speaks %d", hi.Protocol, ProtocolVersion), fmt.Errorf("agent protocol %d", hi.Protocol))
	}
	return sess, rec, hi.hello, nil
}

func (l *link) monitor() {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	count := 0
	for {
		select {
		case <-l.ctx.Done():
			return
		case <-ticker.C:
			if !l.hub.current(l.record) {
				l.cancel()
				l.ws.CloseNow()
				return
			}
			count++
			if count%10 == 0 {
				ctx, cancel := context.WithTimeout(l.ctx, 10*time.Second)
				err := l.ws.Ping(ctx)
				cancel()
				if err != nil {
					l.cancel()
					l.ws.CloseNow()
					return
				}
			}
		}
	}
}

// Refusals before the upgrade.
const reasonPending = "Too many agent handshakes waiting"

// outdatedFor is how long an agent that spoke an older protocol shows as
// outdated in update state. Agents retry well within it.
const outdatedFor = 2 * time.Minute

// oldAgentError is the refusal of an agent that sent a JSON text hello: a
// release before wire version 2.
type oldAgentError struct{ protocol int }

func (e *oldAgentError) Error() string {
	return fmt.Sprintf("agent protocol %d is older than %d: upgrade the agent by hand and reissue its credential", e.protocol, ProtocolVersion)
}

// noteOutdated remembers the machine behind an older agent, so update state
// can say why it stays offline. Such an agent still sends its token as a
// bearer on the upgrade. That token names the machine and is used for
// nothing else. A token that matches no machine is ignored.
func (h *Hub) noteOutdated(r *http.Request) {
	// Tokens and tickets both come from secret: 64 lower case hex.
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || !validTicket(token) {
		return
	}
	rec, err := h.record(token)
	if err != nil {
		return
	}
	h.mu.Lock()
	h.outdated[rec.ID] = time.Now()
	h.mu.Unlock()
}

// isOutdated reports a machine whose agent spoke an older protocol within
// outdatedFor. The caller holds h.mu.
func (h *Hub) isOutdated(id string) bool {
	at, ok := h.outdated[id]
	if ok && time.Since(at) > outdatedFor {
		delete(h.outdated, id)
		return false
	}
	return ok
}

// ticketKey is the tickets map key. Lookups hash the ticket first, so
// their timing says nothing about stored tickets.
func ticketKey(ticket string) [sha256.Size]byte { return sha256.Sum256([]byte(ticket)) }

// validTicket checks the form secret makes: 64 lower case hex characters.
func validTicket(ticket string) bool {
	if len(ticket) != 64 {
		return false
	}
	_, err := hex.DecodeString(ticket)
	return err == nil && strings.ToLower(ticket) == ticket
}

// acceptStream takes a stream upgrade by its ticket alone. The ticket is
// single use and names its machine link.
func (h *Hub) acceptStream(w http.ResponseWriter, r *http.Request) {
	ticket := r.Header.Get(ticketHeader)
	if !validTicket(ticket) {
		http.Error(w, "Invalid stream ticket", http.StatusForbidden)
		return
	}
	key := ticketKey(ticket)
	h.mu.Lock()
	p := h.tickets[key]
	delete(h.tickets, key)
	h.mu.Unlock()
	if p == nil {
		http.Error(w, "Invalid stream ticket", http.StatusForbidden)
		return
	}
	l := p.link
	if l.ctx.Err() != nil {
		http.Error(w, "Machine offline", http.StatusConflict)
		return
	}
	c, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	c.SetReadLimit(maxFrame)
	s := &stream{ws: c, ticket: ticket, done: make(chan struct{})}
	defer s.close()
	select {
	case p.ch <- s:
	case <-l.ctx.Done():
		return
	case <-time.After(operationTimeout):
		return
	}
	select {
	case <-s.done:
	case <-l.ctx.Done():
	}
}

// send seals v onto the control link. A failed write ends the link, since
// the agent would see a sequence gap.
func (l *link) send(v any) error {
	if err := writeSealed(l.ctx, l.ws, l.sess, v); err != nil {
		l.cancel()
		l.ws.CloseNow()
		return err
	}
	return nil
}

func (l *link) open(ctx context.Context, kind string) (*stream, error) {
	select {
	case l.slots <- struct{}{}:
	default:
		return nil, errors.New("machine stream limit reached")
	}
	ticket := secret()
	key := ticketKey(ticket)
	ch := make(chan *stream)
	h := l.hub
	h.mu.Lock()
	h.tickets[key] = &pending{link: l, ch: ch}
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.tickets, key)
		h.mu.Unlock()
	}()
	if err := l.send(invitation{Ticket: ticket, Kind: kind}); err != nil {
		<-l.slots
		return nil, err
	}
	select {
	case s := <-ch:
		go func() {
			<-s.done
			<-l.slots
		}()
		return s, nil
	case <-ctx.Done():
		<-l.slots
		return nil, ctx.Err()
	case <-l.ctx.Done():
		<-l.slots
		return nil, errors.New("machine offline")
	case <-time.After(operationTimeout):
		<-l.slots
		return nil, errors.New("agent stream timeout")
	}
}

func (h *Hub) List() ([]Info, error) {
	records, err := Records(h.Dir)
	if err != nil {
		return nil, err
	}
	infos := []Info{}
	if h.Local != nil {
		infos = append(infos, h.LocalInfo)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, r := range records {
		if r.Revoked {
			continue
		}
		if l := h.links[r.ID]; l != nil && l.record.Hash == r.Hash {
			infos = append(infos, l.info)
		} else {
			infos = append(infos, Info{ID: r.ID, Name: r.Name, Features: []string{}})
		}
	}
	slices.SortFunc(infos, func(a, b Info) int { return strings.Compare(a.Name, b.Name) })
	return infos, nil
}

// Resolve never falls back to another machine for an explicit selection.
// The sealed endpoint of a remote machine copies frames to its agent. Its
// sealed files read over agent file streams. Files are reached by file ID
// only: no machine offers a read by path to the hub.
func (h *Hub) Resolve(id string) (node.Sealed, node.SealedFiles, Info, <-chan struct{}, error) {
	if id == "" {
		id = "local"
	}
	if id == "local" && h.Local != nil {
		files, _ := h.Local.(node.SealedFiles)
		return h.Local, files, h.LocalInfo, nil, nil
	}
	h.mu.Lock()
	l := h.links[id]
	h.mu.Unlock()
	if l == nil {
		return nil, nil, Info{}, nil, errors.New("machine offline or not found")
	}
	records, err := Records(h.Dir)
	if err != nil {
		return nil, nil, Info{}, nil, err
	}
	if !registered(records, l.record) {
		return nil, nil, Info{}, nil, errors.New("machine revoked")
	}
	n := &remote{link: l, conns: make(map[node.ConnID]*stream)}
	return n, n, l.info, l.ctx.Done(), nil
}
