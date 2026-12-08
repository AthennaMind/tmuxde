// Package sealed runs channel N for one node. An Endpoint sits in front of
// any node.Node. It answers device and pair handshakes, opens client frames
// into messages for the node and seals the node's messages into frames.
//
// The hub only copies frames between the browser and an Endpoint. It never
// sees a key or a plaintext message of channel N.
//
// Per connection the Endpoint moves through four states:
//
//  1. Hello: the first frame must be a device or pair hello. A failed hello
//     gets a plaintext alert, then the socket closes.
//  2. Confirm: the next frame is the initiator confirm. In pair mode a wrong
//     code gets the bad-code alert.
//  3. Pair: after a pair confirm the node sends pair:node and waits for
//     pair:device. It burns the code, stores the device, sends pair:done
//     and closes the socket.
//  4. Open: after a device confirm the inner node is opened. Every later
//     frame is one sealed client message.
//
// Any seal, sequence or frame error closes the socket. Nothing replays.
//
// The Endpoint answers file:open and file:close itself and serves the open
// files to the hub as sealed chunks by file ID, see file.go.
//
// The server's own Endpoint, machine ID local, keeps its paired devices in
// its trust store and is the one pairing target. An agent's Endpoint reads
// the devices paired with the server from a read only source the hub fills,
// see WithReadOnlyDevices. It never pairs and refuses device messages.
package sealed

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"sync"
	"time"

	"tmuxde/internal/node"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// Error codes of the sealed error messages the Endpoint sends itself.
const (
	// CodeInvalidMessage answers a client message that does not decode or
	// that belongs to the hub.
	CodeInvalidMessage = "INVALID_MESSAGE"
	// CodeHandlerError answers a client message the inner node failed on.
	CodeHandlerError = "HANDLER_ERROR"
)

// Pair mode inner messages. They travel sealed after both confirms.
const (
	typePairNode   = "pair:node"
	typePairDevice = "pair:device"
	typePairDone   = "pair:done"
)

// defaultDeviceName names a device whose pair:device has an empty name.
const defaultDeviceName = "Device"

var (
	// ErrNotOpen means HandleSealed or CloseSealed got an unknown ID.
	ErrNotOpen = errors.New("sealed: connection not open")
	// ErrClosed means the connection is closing or its handshake ended.
	ErrClosed = errors.New("sealed: connection closed")
	// errPair reports a pair:device message that is not valid.
	errPair = errors.New("sealed: invalid pair:device message")
)

// Option configures an Endpoint.
type Option func(*Endpoint)

// WithName sets the machine name pair:node shows to a pairing browser.
// The default is the hostname.
func WithName(name string) Option {
	return func(e *Endpoint) {
		if name != "" {
			e.name = name
		}
	}
}

// WithLogger sets the logger. It gets handshake failures, pairings and
// revocations, never message content. The default discards.
func WithLogger(l *slog.Logger) Option {
	return func(e *Endpoint) {
		if l != nil {
			e.logger = l
		}
	}
}

// WithPollInterval sets how often open device connections are checked
// against the paired devices. The default is trust.PollInterval.
func WithPollInterval(d time.Duration) Option {
	return func(e *Endpoint) {
		if d > 0 {
			e.interval = d
		}
	}
}

// Devices is where an Endpoint finds paired devices. *trust.Store is one.
// *trust.DeviceSet is the read only one of an agent.
type Devices interface {
	// Device returns the paired device with id, or trust.ErrUnknownDevice.
	Device(id string) (trust.Device, error)
	// Devices returns every paired device.
	Devices() ([]trust.Device, error)
	// DeviceCount returns how many devices are paired.
	DeviceCount() (int, error)
}

var (
	_ Devices = (*trust.Store)(nil)
	_ Devices = (*trust.DeviceSet)(nil)
)

// WithReadOnlyDevices makes devices the paired devices of the Endpoint, in
// place of the trust store. An agent runs this way: it trusts the devices
// paired with the server, which the hub sends it. The Endpoint then never
// pairs. Every pair hello gets the decoy reply and fails with bad-code.
// device:list, device:rename, device:revoke and pair:create get
// INVALID_MESSAGE. The node key still comes from the trust store, and the
// sweep reads devices.
func WithReadOnlyDevices(devices Devices) Option {
	return func(e *Endpoint) {
		if devices != nil {
			e.devices = devices
			e.readOnly = true
		}
	}
}

// WithNodeKeys lets the Endpoint answer node-key:list with what list
// returns: the pinned node keys of the agents. Only the server's own
// Endpoint, machine ID local, has it. Every other Endpoint answers
// node-key:list with INVALID_MESSAGE.
func WithNodeKeys(list func() ([]protocol.NodeKeyInfo, error)) Option {
	return func(e *Endpoint) {
		e.nodeKeys = list
	}
}

// WithDevicesChanged makes the Endpoint call changed after it paired,
// renamed or revoked a device itself. The server's own Endpoint tells the
// hub this way, so agents get the new device list at once instead of at
// the next poll. changed must not block. A read only Endpoint changes no
// device and never calls it.
func WithDevicesChanged(changed func()) Option {
	return func(e *Endpoint) {
		e.devicesChanged = changed
	}
}

// Endpoint implements node.Sealed over an inner node.Node.
type Endpoint struct {
	inner node.Node
	// store holds the node key. Unless readOnly, it also holds the paired
	// devices and pairing codes.
	store *trust.Store
	// devices are the paired devices: store, or a read only source.
	devices Devices
	// readOnly turns pairing and device messages off.
	readOnly bool
	// nodeKeys answers node-key:list. Nil refuses it.
	nodeKeys func() ([]protocol.NodeKeyInfo, error)
	// devicesChanged runs after the Endpoint changed the paired devices.
	// Nil does nothing.
	devicesChanged func()
	name           string
	logger         *slog.Logger
	interval       time.Duration

	keyMu sync.Mutex
	key   *seal.PrivateKey

	mu       sync.Mutex
	conns    map[node.ConnID]*conn
	sweeping bool

	// filesMu guards files, fileClock and conn.files. See file.go.
	filesMu   sync.Mutex
	files     map[string]*openFile
	fileClock uint64
}

var _ node.Sealed = (*Endpoint)(nil)

// New returns an Endpoint for inner with the trust state in store. Both are
// required. The node key loads on the first hello or on PublicKey.
func New(inner node.Node, store *trust.Store, opts ...Option) *Endpoint {
	e := &Endpoint{
		inner:    inner,
		store:    store,
		devices:  store,
		name:     "tmuxde",
		logger:   slog.New(slog.DiscardHandler),
		interval: trust.PollInterval,
		conns:    make(map[node.ConnID]*conn),
		files:    make(map[string]*openFile),
	}
	if host, err := os.Hostname(); err == nil && host != "" {
		e.name = host
	}
	for _, opt := range opts {
		opt(e)
	}
	return e
}

// PublicKey returns the node key A and creates it on first use. Call it at
// startup to fail early on a damaged key file and to log the fingerprint.
func (e *Endpoint) PublicKey() (*seal.PublicKey, error) {
	k, err := e.nodeKey()
	if err != nil {
		return nil, err
	}
	return k.PublicKey(), nil
}

// nodeKey loads the node key once. A new node key needs a restart.
func (e *Endpoint) nodeKey() (*seal.PrivateKey, error) {
	e.keyMu.Lock()
	defer e.keyMu.Unlock()
	if e.key != nil {
		return e.key, nil
	}
	k, err := e.store.NodeKey()
	if err != nil {
		return nil, err
	}
	e.key = k
	return k, nil
}

// OpenSealed starts connection id. The first frame for it must be a hello.
func (e *Endpoint) OpenSealed(ctx context.Context, id node.ConnID, out node.FrameSink) error {
	if out == nil {
		return fmt.Errorf("sealed: open connection %d: frame sink is nil", id)
	}
	cctx, cancel := context.WithCancel(ctx)
	c := &conn{e: e, id: id, ctx: cctx, cancel: cancel, out: out}
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, ok := e.conns[id]; ok {
		cancel()
		return fmt.Errorf("sealed: connection %d is already open", id)
	}
	e.conns[id] = c
	return nil
}

// HandleSealed takes one frame from the browser. An error is fatal: the
// Endpoint has asked the sink to close by then. A message the inner node
// fails on is not an error here. It gets a sealed error message instead.
func (e *Endpoint) HandleSealed(ctx context.Context, id node.ConnID, frame []byte) error {
	e.mu.Lock()
	c := e.conns[id]
	e.mu.Unlock()
	if c == nil {
		return fmt.Errorf("%w: %d", ErrNotOpen, id)
	}
	err := c.handle(ctx, frame)
	if err != nil {
		c.drop()
		e.logger.Info("sealed connection dropped", "conn", uint64(id), "error", err)
	}
	return err
}

// CloseSealed ends connection id. It closes the inner connection, counts an
// abandoned pairing attempt and wipes the keys.
func (e *Endpoint) CloseSealed(id node.ConnID) {
	e.mu.Lock()
	c := e.conns[id]
	delete(e.conns, id)
	e.mu.Unlock()
	if c != nil {
		c.close()
	}
}

// watch starts the revocation sweep unless it runs.
func (e *Endpoint) watch() {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.sweeping {
		e.sweeping = true
		go e.sweep()
	}
}

// sweepFailures is how many failed device reads in a row close every
// device connection. One failed read, such as a brief EMFILE, closes none.
const sweepFailures = 2

// sweep closes every open device connection whose device is no longer
// paired: gone from devices.json, or from the list the hub sent an agent.
// It runs while device connections are open. Devices that cannot be read
// sweepFailures times in a row trust no device, as handshakes do.
//
// It reads the full list each time instead of using trust WatchDevices.
// WatchDevices reports only devices it saw at an earlier poll, so a device
// paired and revoked between two polls would keep its socket.
func (e *Endpoint) sweep() {
	ticker := time.NewTicker(e.interval)
	defer ticker.Stop()
	failed := 0
	for range ticker.C {
		e.mu.Lock()
		var open []*conn
		for _, c := range e.conns {
			if c.device() != "" {
				open = append(open, c)
			}
		}
		if len(open) == 0 {
			e.sweeping = false
			e.mu.Unlock()
			return
		}
		e.mu.Unlock()
		failed = e.sweepOnce(open, failed)
	}
}

// sweepOnce reads the paired devices once and closes the connections in
// open whose device is gone. failed counts the failed reads in a row
// before this one. It returns the new count: zero after a good read.
func (e *Endpoint) sweepOnce(open []*conn, failed int) int {
	list, err := e.devices.Devices()
	if err != nil {
		failed++
		if failed < sweepFailures {
			e.logger.Warn("paired devices unreadable, reading again at next poll", "error", err)
			return failed
		}
		e.logger.Error("paired devices unreadable, closing device connections", "error", err)
	} else {
		failed = 0
	}
	paired := make(map[string]bool, len(list))
	for _, d := range list {
		paired[d.ID] = true
	}
	for _, c := range open {
		if id := c.device(); !paired[id] && !c.isRevoking() {
			e.logger.Info("device revoked, closing connection", "conn", uint64(c.id), "device", id)
			c.revoke()
		}
	}
	return failed
}

type state uint8

const (
	stateHello state = iota
	stateConfirm
	statePair
	stateOpen
	stateDone
)

// conn is one browser connection. HandleSealed calls arrive one at a time.
// CloseSealed, the sweep and node sends run beside them.
type conn struct {
	e      *Endpoint
	id     node.ConnID
	ctx    context.Context
	cancel context.CancelFunc
	out    node.FrameSink
	once   sync.Once

	// sess is set once, before the inner node or pair exchange can send.
	// Session is safe for concurrent use.
	sess *seal.Session

	mu       sync.Mutex
	state    state
	closed   bool
	opened   bool
	resp     *seal.Responder
	deviceID string
	codeID   string
	creator  string
	// revoking is set while this connection revokes its own device, so
	// the sweep leaves it until the answer is out. See devices.go.
	revoking bool
	// revoked is set once the device of this connection lost its trust.
	// Nothing more is sent or opened for it, see revoke.
	revoked bool

	// files are the files this connection opened. Endpoint.filesMu
	// guards it.
	files map[string]*openFile
}

// drop asks the hub to close the socket. It does nothing once CloseSealed
// ran, since the hub closes the socket then anyway.
func (c *conn) drop() {
	c.once.Do(c.out.Close)
}

// revoke ends a connection whose device was revoked. It stops message
// handling, stops work the inner node took but has not started, closes
// the open files at once, so their IDs read as not found right away, and
// asks the hub to drop the socket. Later sends fail. The rest is released
// when the hub calls CloseSealed.
func (c *conn) revoke() {
	c.mu.Lock()
	c.revoked = true
	c.state = stateDone
	opened := c.opened
	c.mu.Unlock()
	if s, ok := c.e.inner.(node.Stopper); ok && opened {
		s.StopConn(c.id)
	}
	c.e.closeFiles(c)
	c.drop()
}

func (c *conn) isRevoked() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.revoked
}

func (c *conn) close() {
	c.once.Do(func() {})
	c.mu.Lock()
	c.closed = true
	c.state = stateDone
	opened, resp, sess := c.opened, c.resp, c.sess
	c.resp = nil
	c.mu.Unlock()
	c.cancel()
	if resp != nil {
		resp.Close()
	}
	// File IDs die with the connection.
	c.e.closeFiles(c)
	if opened {
		c.e.inner.Close(c.id)
	}
	// After the inner close, so no node send waits on a closed session.
	if sess != nil {
		sess.Close()
	}
}

// device returns the device of an open connection. A closed or revoked
// one has none, so the sweep and closeDevice pass it by.
func (c *conn) device() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.revoked {
		return ""
	}
	return c.deviceID
}

func (c *conn) handle(ctx context.Context, frame []byte) error {
	c.mu.Lock()
	st, closed := c.state, c.closed
	c.mu.Unlock()
	if closed {
		return ErrClosed
	}
	switch st {
	case stateHello:
		return c.hello(ctx, frame)
	case stateConfirm:
		return c.confirm(ctx, frame)
	case statePair:
		return c.pairDevice(ctx, frame)
	case stateOpen:
		return c.message(ctx, frame)
	}
	return ErrClosed
}

// alert sends a plaintext alert. Only handshake failures send one.
func (c *conn) alert(ctx context.Context, err error) {
	if a, ok := seal.AlertFor(err); ok {
		_ = c.out.SendFrame(ctx, seal.AlertFrame(seal.ChannelNode, a))
	}
}

func (c *conn) hello(ctx context.Context, frame []byte) error {
	key, err := c.e.nodeKey()
	if err != nil {
		c.e.logger.Error("node key unavailable", "error", err)
		c.alert(ctx, seal.AlertHandshake)
		return err
	}
	devices, err := c.e.devices.DeviceCount()
	if err != nil {
		// A damaged devices.json trusts no device.
		c.e.logger.Error("paired devices unreadable", "error", err)
		devices = 0
	}
	source, store := c.e.devices, c.e.store
	cfg := seal.NodeConfig{
		Key:     key,
		Devices: devices,
		LookupDevice: func(id string) (*seal.PublicKey, bool) {
			d, err := source.Device(id)
			if err != nil {
				return nil, false
			}
			pk, err := d.Key()
			return pk, err == nil
		},
	}
	// Without LookupCode every code ID is not live, so a read only
	// Endpoint answers each pair hello with the decoy reply.
	if !c.e.readOnly {
		cfg.LookupCode = func(id string) ([]byte, error) {
			p, err := store.LookupPairing(id)
			if err != nil {
				if !errors.Is(err, trust.ErrBadCode) {
					c.e.logger.Error("pairing codes unreadable", "error", err)
				}
				return nil, err
			}
			// ReadHello runs under c.mu.
			c.creator = p.Creator
			return p.PSK, nil
		}
		cfg.PairFailed = func(id string) {
			burned, err := store.FailPairing(id)
			if err != nil {
				c.e.logger.Error("pairing failure not counted", "code", id, "error", err)
				return
			}
			c.e.logger.Info("pairing attempt failed", "code", id, "burned", burned)
		}
	}
	resp, err := seal.NewNodeResponder(cfg)
	if err != nil {
		c.alert(ctx, seal.AlertHandshake)
		return err
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		resp.Close()
		return ErrClosed
	}
	reply, err := resp.ReadHello(frame)
	if err != nil {
		resp.Close()
		c.state = stateDone
	} else {
		c.resp = resp
		c.state = stateConfirm
	}
	c.mu.Unlock()
	if err != nil {
		c.alert(ctx, err)
		return fmt.Errorf("hello: %w", err)
	}
	return c.out.SendFrame(ctx, reply)
}

func (c *conn) confirm(ctx context.Context, frame []byte) error {
	c.mu.Lock()
	resp := c.resp
	if c.closed || resp == nil {
		c.mu.Unlock()
		return ErrClosed
	}
	confirm, sess, err := resp.ReadConfirm(frame)
	mode, deviceID, codeID := resp.Mode(), resp.DeviceID(), resp.CodeID()
	resp.Close()
	c.resp = nil
	if err != nil {
		c.state = stateDone
		c.mu.Unlock()
		// Only pair mode carries an alert here.
		c.alert(ctx, err)
		return fmt.Errorf("confirm: %w", err)
	}
	if mode == seal.ModePair && c.e.readOnly {
		// The decoy reply makes every pair confirm fail. This is a guard.
		c.state = stateDone
		c.mu.Unlock()
		sess.Close()
		return errors.New("confirm: pairing is off on this machine")
	}
	c.sess = sess
	if mode == seal.ModePair {
		c.codeID = codeID
		c.state = statePair
	} else {
		c.deviceID = deviceID
		c.state = stateOpen
	}
	c.mu.Unlock()

	if mode == seal.ModePair {
		if err := c.out.SendFrame(ctx, confirm); err != nil {
			return err
		}
		key, err := c.e.nodeKey()
		if err != nil {
			return err
		}
		b, err := json.Marshal(pairNode{Type: typePairNode, PublicKey: key.PublicKey().Bytes(), Name: c.e.name})
		if err != nil {
			return err
		}
		return c.sendPlain(ctx, b)
	}

	// Registered before the check, so a revocation after it is swept.
	c.e.watch()
	if _, err := c.e.devices.Device(deviceID); err != nil {
		return fmt.Errorf("device %s: %w", deviceID, err)
	}
	if err := c.e.inner.Open(c.ctx, c.id, sink{c}); err != nil {
		return fmt.Errorf("open node connection: %w", err)
	}
	c.mu.Lock()
	closed := c.closed
	c.opened = !closed
	c.mu.Unlock()
	if closed {
		// CloseSealed ran during Open and did not see it.
		c.e.inner.Close(c.id)
		return ErrClosed
	}
	return nil
}

// pairDevice handles the one message after pair:node. The code burns
// before the device is stored, so each code pairs one device at most.
func (c *conn) pairDevice(ctx context.Context, frame []byte) error {
	plaintext, err := c.sess.Open(frame)
	if err != nil {
		return err
	}
	c.mu.Lock()
	c.state = stateDone
	codeID, creator := c.codeID, c.creator
	c.mu.Unlock()
	var m pairDevice
	if err := json.Unmarshal(plaintext, &m); err != nil || m.Type != typePairDevice {
		return errPair
	}
	pk, err := seal.ParsePublicKey(m.PublicKey)
	if err != nil {
		return fmt.Errorf("%w: %w", errPair, err)
	}
	name := m.Name
	if strings.TrimSpace(name) == "" {
		name = defaultDeviceName
	}
	name, err = trust.CleanDeviceName(name)
	if err != nil {
		return fmt.Errorf("%w: %w", errPair, err)
	}
	if err := c.e.store.BurnPairing(codeID); err != nil {
		return fmt.Errorf("burn pairing code %s: %w", codeID, err)
	}
	d, err := c.e.store.AddDevice(pk, name, addedBy(codeID, creator))
	if err != nil {
		return fmt.Errorf("store device: %w", err)
	}
	c.e.logger.Info("device paired", "device", d.ID, "name", d.Name, "code", codeID)
	c.e.changed()
	b, err := json.Marshal(pairDone{Type: typePairDone, DeviceID: d.ID})
	if err != nil {
		return err
	}
	if err := c.sendPlain(ctx, b); err != nil {
		return err
	}
	// The browser pins the node key and reconnects in device mode.
	c.drop()
	return nil
}

// addedBy records where a paired device came from, such as "code ABCD by
// cli".
func addedBy(codeID, creator string) string {
	s := "code " + codeID
	if creator != "" && len(creator) < 200 {
		s += " by " + creator
	}
	return s
}

func (c *conn) message(ctx context.Context, frame []byte) error {
	plaintext, err := c.sess.Open(frame)
	if err != nil {
		return err
	}
	msg, err := client.Decode(plaintext)
	if err != nil {
		return c.reply(ctx, CodeInvalidMessage, err.Error())
	}
	if hubOwned(msg.WireType()) {
		return c.reply(ctx, CodeInvalidMessage, msg.WireType()+" is not a node message")
	}
	// The endpoint keeps sealed file state itself, see file.go.
	switch m := msg.(type) {
	case *client.FileOpen:
		return c.openFile(ctx, m)
	case *client.FileClose:
		c.e.closeFile(c, m.FileID)
		return nil
	}
	// Device messages act on the trust store, see devices.go. So does
	// node-key:list.
	if handled, err := c.deviceMessage(ctx, msg); handled {
		return err
	}
	if err := c.e.inner.Handle(ctx, c.id, msg); err != nil {
		if ctx.Err() != nil || c.isClosed() {
			return nil
		}
		// The trust-only local endpoint refuses every node message. That
		// is expected, so it must not fill the log.
		if errors.Is(err, node.ErrDisabled) {
			c.e.logger.Debug("message refused, no local machine", "conn", uint64(c.id), "type", msg.WireType())
		} else {
			c.e.logger.Error("message handler failed", "conn", uint64(c.id), "type", msg.WireType(), "error", err)
		}
		return c.reply(ctx, CodeHandlerError, err.Error())
	}
	return nil
}

// changed reports a change of the paired devices, see WithDevicesChanged.
func (e *Endpoint) changed() {
	if e.devicesChanged != nil {
		e.devicesChanged()
	}
}

func (c *conn) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

// reply sends a sealed error message. Only a broken session is fatal.
func (c *conn) reply(ctx context.Context, code, text string) error {
	err := sink{c}.Send(ctx, &server.Error{Type: "error", Code: code, Message: text})
	if err == nil || errors.Is(err, seal.ErrTooLarge) || ctx.Err() != nil {
		return nil
	}
	return err
}

// sendPlain seals one plaintext and hands the frame to the hub under the
// session's send lock, so wire order equals sequence order. A failed send
// leaves a sequence gap, so the socket closes. A plaintext above the limit
// uses no sequence number and keeps the socket.
func (c *conn) sendPlain(ctx context.Context, plaintext []byte) error {
	if c.isRevoked() {
		return ErrClosed
	}
	err := c.sess.SealTo(plaintext, func(frame []byte) error {
		return c.out.SendFrame(ctx, frame)
	})
	if err != nil && !errors.Is(err, seal.ErrTooLarge) {
		c.drop()
	}
	return err
}

// sink is the inner node's view of the connection.
type sink struct{ c *conn }

func (s sink) Send(ctx context.Context, msg server.Message) error {
	b, err := encode(msg, seal.MaxS2CPlaintext)
	if err != nil {
		return err
	}
	return s.c.sendPlain(ctx, b)
}

// Drop asks the hub to close the socket. The inner node calls it for a
// browser that stopped reading its broadcasts. It does not block.
func (s sink) Drop() { s.c.drop() }

// encode encodes msg within limit plaintext bytes. An editor baseline that
// does not fit drops its optional content.
func encode(msg server.Message, limit int) ([]byte, error) {
	b, err := server.Encode(msg)
	if err != nil || len(b) <= limit {
		return b, err
	}
	if reply, ok := msg.(*server.RepoResult); ok {
		if baseline, ok := reply.Result.(*protocol.RepoBaseline); ok {
			return server.Encode(&server.RepoResult{
				Type: reply.Type, RequestID: reply.RequestID,
				Result: &protocol.RepoBaseline{Kind: "baseline", Root: baseline.Root},
			})
		}
	}
	return b, nil
}

// hubOwned reports a client message only the hub answers. A browser sends
// it on channel H, never on N.
func hubOwned(kind string) bool {
	return kind == "ping" || kind == "hub:request" || strings.HasPrefix(kind, "dictation:")
}

// pairNode is the node's first pair mode message. PublicKey encodes as
// standard base64.
type pairNode struct {
	Type      string `json:"type"`
	PublicKey []byte `json:"publicKey"`
	Name      string `json:"name"`
}

// pairDevice is the browser's answer with device key D.
type pairDevice struct {
	Type      string `json:"type"`
	PublicKey []byte `json:"publicKey"`
	Name      string `json:"name"`
}

// pairDone ends a pairing. DeviceID is hex.
type pairDone struct {
	Type     string `json:"type"`
	DeviceID string `json:"deviceId"`
}
