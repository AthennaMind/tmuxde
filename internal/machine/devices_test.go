package machine

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"tmuxde/internal/node"
	"tmuxde/internal/node/sealed"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// serverDevices is the trust store of the server, in the hub's config dir.
func serverDevices(t *testing.T, hub *Hub) *trust.Store {
	t.Helper()
	store, err := trust.New(hub.Dir)
	if err != nil {
		t.Fatal(err)
	}
	return store
}

// pairWithServer pairs a new device with the server and returns its key.
func pairWithServer(t *testing.T, store *trust.Store) *seal.PrivateKey {
	t.Helper()
	d, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddDevice(d.PublicKey(), "browser", "test"); err != nil {
		t.Fatal(err)
	}
	return d
}

// entryFor is the wire entry of device d.
func entryFor(d *seal.PrivateKey) deviceEntry {
	return deviceEntry{ID: d.PublicKey().DeviceID(), PublicKey: encodeKey(d.PublicKey())}
}

// withEndpoint gives a an agent's sealed endpoint over a node that fails
// every message, with its own node key and the devices the hub sends.
func withEndpoint(t *testing.T, a *Agent) (*sealed.Endpoint, *trust.DeviceSet) {
	t.Helper()
	store, err := trust.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	set := &trust.DeviceSet{}
	ep := sealed.New(node.Disabled{}, store, sealed.WithReadOnlyDevices(set), sealed.WithPollInterval(20*time.Millisecond))
	key, err := ep.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	a.Node, a.NodeKey, a.Devices = ep, key, set
	return ep, set
}

func deviceCount(set *trust.DeviceSet) int {
	n, _ := set.DeviceCount()
	return n
}

// deviceSocket is one browser socket on a machine as the hub's relay sees
// it: the frame sink of the machine's sealed endpoint.
type deviceSocket struct {
	frames chan []byte
	closed chan struct{}
	once   sync.Once
}

func (s *deviceSocket) SendFrame(ctx context.Context, frame []byte) error {
	select {
	case s.frames <- frame:
		return nil
	case <-s.closed:
		return errors.New("socket closed")
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *deviceSocket) Close() { s.once.Do(func() { close(s.closed) }) }

func (s *deviceSocket) isClosed() bool {
	select {
	case <-s.closed:
		return true
	default:
		return false
	}
}

func (s *deviceSocket) waitClosed(t *testing.T) {
	t.Helper()
	select {
	case <-s.closed:
	case <-time.After(5 * time.Second):
		t.Fatal("socket stayed open")
	}
}

// next returns the next frame the node sent on s.
func (s *deviceSocket) next(t *testing.T) []byte {
	t.Helper()
	select {
	case frame := <-s.frames:
		return frame
	case <-time.After(5 * time.Second):
		t.Fatal("no frame from the node")
	}
	return nil
}

// openDevice runs a device handshake for d on machine n with node key
// nodeKey. An alert from the node comes back as the error.
func openDevice(t *testing.T, n node.Sealed, id node.ConnID, d *seal.PrivateKey, nodeKey *seal.PublicKey) (*deviceSocket, error) {
	t.Helper()
	s, _, err := openDeviceSession(t, n, id, d, nodeKey)
	return s, err
}

// openDeviceSession runs openDevice and also returns the session, so the
// test can send messages.
func openDeviceSession(t *testing.T, n node.Sealed, id node.ConnID, d *seal.PrivateKey, nodeKey *seal.PublicKey) (*deviceSocket, *seal.Session, error) {
	t.Helper()
	ini, err := seal.NewDeviceInitiator(d, nodeKey)
	if err != nil {
		t.Fatal(err)
	}
	defer ini.Close()
	s := &deviceSocket{frames: make(chan []byte, 16), closed: make(chan struct{})}
	if err := n.OpenSealed(t.Context(), id, s); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { n.CloseSealed(id) })
	if err := n.HandleSealed(t.Context(), id, ini.Hello()); err != nil {
		t.Fatal(err)
	}
	confirm, sess, err := ini.ReadReply(s.next(t))
	if err != nil {
		return s, nil, err
	}
	t.Cleanup(sess.Close)
	if err := n.HandleSealed(t.Context(), id, confirm); err != nil {
		t.Fatal(err)
	}
	return s, sess, nil
}

// pairLocal pairs a new device with code text on machine n, as a browser
// pairs with the server, and returns its key.
func pairLocal(t *testing.T, n node.Sealed, id node.ConnID, text string) *seal.PrivateKey {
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
	s := &deviceSocket{frames: make(chan []byte, 16), closed: make(chan struct{})}
	if err := n.OpenSealed(t.Context(), id, s); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { n.CloseSealed(id) })
	if err := n.HandleSealed(t.Context(), id, ini.Hello()); err != nil {
		t.Fatal(err)
	}
	confirm, _, err := ini.ReadReply(s.next(t))
	if err != nil {
		t.Fatal(err)
	}
	if err := n.HandleSealed(t.Context(), id, confirm); err != nil {
		t.Fatal(err)
	}
	sess, err := ini.ReadConfirm(s.next(t))
	if err != nil {
		t.Fatal(err)
	}
	defer sess.Close()
	if _, err := sess.Open(s.next(t)); err != nil {
		t.Fatal(err)
	}
	d, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	sendJSON(t, n, id, sess, map[string]any{"type": "pair:device", "publicKey": d.PublicKey().Bytes(), "name": "Phone"})
	plaintext, err := sess.Open(s.next(t))
	if err != nil {
		t.Fatal(err)
	}
	var done struct {
		Type     string `json:"type"`
		DeviceID string `json:"deviceId"`
	}
	if err := json.Unmarshal(plaintext, &done); err != nil || done.Type != "pair:done" || done.DeviceID != d.PublicKey().DeviceID() {
		t.Fatalf("pair:done = %+v, %v", done, err)
	}
	s.waitClosed(t)
	return d
}

// sendJSON seals v onto connection id of machine n.
func sendJSON(t *testing.T, n node.Sealed, id node.ConnID, sess *seal.Session, v any) {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	frame, err := sess.Seal(b)
	if err != nil {
		t.Fatal(err)
	}
	if err := n.HandleSealed(t.Context(), id, frame); err != nil {
		t.Fatal(err)
	}
}

// logBuffer collects log lines from several goroutines.
type logBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *logBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *logBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// The first device list follows the welcome and precedes every
// invitation. Each change reaches the link. A push that starts behind the
// current version sends the list at once. TestDeviceListChangeBeforeRegister
// drives a change between the first list and registration.
func TestDeviceListOrder(t *testing.T) {
	hub := newTestHub(t)
	// The test polls by hand.
	hub.devicePoll = time.Hour
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	server := serverDevices(t, hub)
	first := pairWithServer(t, server)
	record, token, err := Edit(hub.Dir, "add", "alpha")
	if err != nil {
		t.Fatal(err)
	}
	raw := controlHandshake(t, site, hub.key.PublicKey(), token, newNodeKey(t))
	if !slices.Equal(raw.devices, []deviceEntry{entryFor(first)}) {
		t.Fatalf("first list %+v", raw.devices)
	}
	waitFor(t, func() bool { return linked(hub, record.ID) })
	l := currentLink(hub, record.ID)
	go func() { _, _ = l.open(t.Context(), "node") }()
	var inv controlMessage
	if err := readSealed(t.Context(), raw.c, raw.sess, &inv); err != nil {
		t.Fatal(err)
	}
	if inv.Kind != "node" || !validTicket(inv.Ticket) || inv.Devices != nil {
		t.Fatalf("invitation %+v", inv)
	}

	second := pairWithServer(t, server)
	if !hub.devices.poll(hub) {
		t.Fatal("poll missed a new device")
	}
	hub.notifyDevices()
	if got := raw.readDevices(t); !slices.Equal(got, []deviceEntry{entryFor(first), entryFor(second)}) {
		t.Fatalf("list after a change %+v", got)
	}
	// A rename changes no key, so nothing is sent.
	if _, err := server.RenameDevice(first.PublicKey().DeviceID(), "renamed"); err != nil {
		t.Fatal(err)
	}
	if hub.devices.poll(hub) {
		t.Fatal("a rename counts as a change")
	}

	// A change without a notify, as one that came before the link was
	// registered.
	if _, err := server.RevokeDevice(first.PublicKey().DeviceID()); err != nil {
		t.Fatal(err)
	}
	if !hub.devices.poll(hub) {
		t.Fatal("poll missed a revoked device")
	}
	version, _ := hub.devices.current()
	go l.pushDevices(hub.devices, version-1)
	if got := raw.readDevices(t); !slices.Equal(got, []deviceEntry{entryFor(second)}) {
		t.Fatalf("list after a revoke %+v", got)
	}
}

// Devices paired with the server reach a connected agent, and the agent
// trusts them and no others. Revoking one on the server closes its
// connections on the agent.
func TestServerDevicesReachAgent(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	server := serverDevices(t, hub)
	d := pairWithServer(t, server)
	a, record := newAgent(t, hub, site.URL, "alpha")
	_, set := withEndpoint(t, a)
	connectAgent(t, hub, site, a, record.ID)
	waitFor(t, func() bool { return deviceCount(set) == 1 })
	remote, _, _, _, err := hub.Resolve(record.ID)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := openDevice(t, remote, 1, d, a.NodeKey)
	if err != nil {
		t.Fatal(err)
	}

	stray, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	refused, err := openDevice(t, remote, 2, stray, a.NodeKey)
	if !isAlert(err, seal.AlertUnknownDevice) {
		t.Fatalf("device not paired with the server: %v", err)
	}
	refused.waitClosed(t)

	later := pairWithServer(t, server)
	waitFor(t, func() bool { return deviceCount(set) == 2 })
	kept, err := openDevice(t, remote, 3, later, a.NodeKey)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := server.RevokeDevice(d.PublicKey().DeviceID()); err != nil {
		t.Fatal(err)
	}
	conn.waitClosed(t)
	if deviceCount(set) != 1 {
		t.Fatalf("agent holds %d devices", deviceCount(set))
	}
	time.Sleep(100 * time.Millisecond)
	if kept.isClosed() {
		t.Fatal("revoking one device closed another")
	}
	if _, err := openDevice(t, remote, 4, d, a.NodeKey); !isAlert(err, seal.AlertUnknownDevice) {
		t.Fatalf("revoked device: %v", err)
	}
}

// devicesFile makes the server's devices.json readable or not. A group
// writable file is refused, so a read fails.
func devicesFile(t *testing.T, hub *Hub, readable bool) {
	t.Helper()
	mode := os.FileMode(0o620)
	if readable {
		mode = 0o600
	}
	if err := os.Chmod(filepath.Join(hub.Dir, trust.DevicesFile), mode); err != nil {
		t.Fatal(err)
	}
}

// One failed read of devices.json sends nothing. Two in a row send an
// empty list, so agents trust no device. A good read in between starts
// the count again.
func TestDevicesUnreadable(t *testing.T) {
	hub := newTestHub(t)
	hub.devicePoll = time.Hour
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	d := pairWithServer(t, serverDevices(t, hub))
	_, token, err := Edit(hub.Dir, "add", "alpha")
	if err != nil {
		t.Fatal(err)
	}
	raw := controlHandshake(t, site, hub.key.PublicKey(), token, newNodeKey(t))
	if len(raw.devices) != 1 {
		t.Fatalf("first list %+v", raw.devices)
	}
	w := hub.devices
	poll := func(want bool) {
		t.Helper()
		if got := w.poll(hub); got != want {
			t.Fatalf("poll reported change %v, want %v", got, want)
		}
	}
	devicesFile(t, hub, false)
	poll(false)
	devicesFile(t, hub, true)
	poll(false)
	devicesFile(t, hub, false)
	poll(false)
	if _, list := w.current(); len(list) != 1 {
		t.Fatalf("one failed read changed the list to %+v", list)
	}
	poll(true)
	hub.notifyDevices()
	if got := raw.readDevices(t); got == nil || len(got) != 0 {
		t.Fatalf("list after two failed reads %+v", got)
	}
	poll(false)
	devicesFile(t, hub, true)
	poll(true)
	hub.notifyDevices()
	if got := raw.readDevices(t); !slices.Equal(got, []deviceEntry{entryFor(d)}) {
		t.Fatalf("list after a good read %+v", got)
	}
}

// A device list that is not valid ends the link, and the agent forgets
// every device.
func TestBadDeviceListEndsLink(t *testing.T) {
	d, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	good := entryFor(d)
	other := newNodeKey(t)
	tooMany := make([]deviceEntry, trust.MaxDevices+1)
	for i := range tooMany {
		tooMany[i] = good
	}
	for name, list := range map[string][]deviceEntry{
		"wrong id":   {{ID: other.DeviceID(), PublicKey: good.PublicKey}},
		"upper id":   {{ID: "ABCDEF" + good.ID[6:], PublicKey: good.PublicKey}},
		"twice":      {good, good},
		"not base64": {{ID: good.ID, PublicKey: "not base64"}},
		"short key":  {{ID: good.ID, PublicKey: base64.StdEncoding.EncodeToString(d.PublicKey().Bytes()[:100])}},
		"too many":   tooMany,
	} {
		t.Run(name, func(t *testing.T) {
			hub := newTestHub(t)
			hub.devicePoll = time.Hour
			site := httptest.NewServer(hub)
			t.Cleanup(site.Close)
			pairWithServer(t, serverDevices(t, hub))
			a, record := newAgent(t, hub, site.URL, "alpha")
			set := &trust.DeviceSet{}
			a.Devices = set
			ended := make(chan error, 1)
			go func() { ended <- connectOnce(t, a, site) }()
			waitFor(t, func() bool { return linked(hub, record.ID) && deviceCount(set) == 1 })

			w := hub.devices
			w.mu.Lock()
			w.list = list
			w.version++
			w.mu.Unlock()
			hub.notifyDevices()
			select {
			case err := <-ended:
				if !errors.Is(err, errDevices) {
					t.Fatalf("link ended with %v, want a device list error", err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("bad list kept the link")
			}
			if deviceCount(set) != 0 {
				t.Fatal("agent kept devices after the link ended")
			}
		})
	}
}

// takeDevices refuses a list that is null, missing or mixed with a ticket.
func TestTakeDevicesShape(t *testing.T) {
	d, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	list := []deviceEntry{entryFor(d)}
	empty := []deviceEntry{}
	set := &trust.DeviceSet{}
	a := &Agent{Devices: set}
	for name, m := range map[string]controlMessage{
		"null":        {Kind: kindDevices},
		"with ticket": {Kind: kindDevices, Ticket: secret(), Devices: &list},
	} {
		if err := a.takeDevices(m); !errors.Is(err, errDevices) {
			t.Errorf("%s: got %v", name, err)
		}
	}
	if err := a.takeDevices(controlMessage{Kind: kindDevices, Devices: &list}); err != nil || deviceCount(set) != 1 {
		t.Fatalf("good list: %v, %d devices", err, deviceCount(set))
	}
	if err := a.takeDevices(controlMessage{Kind: kindDevices, Devices: &empty}); err != nil || deviceCount(set) != 0 {
		t.Fatalf("empty list: %v, %d devices", err, deviceCount(set))
	}
	// An agent without a set checks lists and drops them.
	if err := (&Agent{}).takeDevices(controlMessage{Kind: kindDevices, Devices: &list}); err != nil {
		t.Fatal(err)
	}
}

// The device watch stops with the hub, and a closed hub starts no new
// watch. TestHubClosedDuringHandshake covers links that finish their
// handshake after Close.
func TestDeviceWatchStopsOnClose(t *testing.T) {
	hub := newTestHub(t)
	w, err := hub.watchDevices()
	if err != nil || w == nil {
		t.Fatalf("watch = %v, %v", w, err)
	}
	if again, err := hub.watchDevices(); err != nil || again != w {
		t.Fatalf("second watch = %v, %v", again, err)
	}
	hub.Close()
	if _, err := hub.watchDevices(); !errors.Is(err, errHubClosed) {
		t.Fatalf("watch after Close = %v", err)
	}
	select {
	case <-w.done:
	case <-time.After(5 * time.Second):
		t.Fatal("device watch kept polling after Close")
	}
}

// A change after the first list went out and before the link is
// registered reaches the agent. The push of the link starts from the
// version of the first list, so it sends the newer one at once.
func TestDeviceListChangeBeforeRegister(t *testing.T) {
	hub := newTestHub(t)
	// Only the change below may produce a new version.
	hub.devicePoll = time.Hour
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	server := serverDevices(t, hub)
	first := pairWithServer(t, server)
	second, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	_, token, err := Edit(hub.Dir, "add", "alpha")
	if err != nil {
		t.Fatal(err)
	}
	changed := make(chan error, 1)
	hub.beforeRegister = func() {
		_, err := server.AddDevice(second.PublicKey(), "browser", "test")
		if err == nil && !hub.devices.poll(hub) {
			err = errors.New("poll missed the new device")
		}
		changed <- err
	}
	raw := controlHandshake(t, site, hub.key.PublicKey(), token, newNodeKey(t))
	if !slices.Equal(raw.devices, []deviceEntry{entryFor(first)}) {
		t.Fatalf("first list %+v", raw.devices)
	}
	if err := <-changed; err != nil {
		t.Fatal(err)
	}
	if got := raw.readDevices(t); !slices.Equal(got, []deviceEntry{entryFor(first), entryFor(second)}) {
		t.Fatalf("list after a change before registration %+v", got)
	}
}

// A hub that closes while a link runs its handshake never registers the
// link. Closed before the device watch, the agent gets 1001 and neither a
// welcome nor a device list. Closed after the first list, it gets 1001
// right after that list.
func TestHubClosedDuringHandshake(t *testing.T) {
	wantClosed := func(t *testing.T, raw *rawControl) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancel()
		_, _, err := raw.c.Read(ctx)
		if ce := closeReason(t, err); ce.Code != websocket.StatusGoingAway || ce.Reason != reasonClosed {
			t.Fatalf("closed with %v, want 1001 %q", ce, reasonClosed)
		}
	}
	t.Run("before the welcome", func(t *testing.T) {
		hub := newTestHub(t)
		site := httptest.NewServer(hub)
		t.Cleanup(site.Close)
		pairWithServer(t, serverDevices(t, hub))
		record, token, err := Edit(hub.Dir, "add", "alpha")
		if err != nil {
			t.Fatal(err)
		}
		hub.Close()
		raw := sendAgentHello(t, site, hub.key.PublicKey(), agentHello{Token: token, NodeKey: encodeKey(newNodeKey(t)), hello: hello{Protocol: ProtocolVersion, Info: Info{Features: []string{}}}})
		wantClosed(t, raw)
		if linked(hub, record.ID) {
			t.Fatal("link registered on a closed hub")
		}
	})
	t.Run("before registration", func(t *testing.T) {
		hub := newTestHub(t)
		hub.beforeRegister = hub.Close
		site := httptest.NewServer(hub)
		t.Cleanup(site.Close)
		d := pairWithServer(t, serverDevices(t, hub))
		record, token, err := Edit(hub.Dir, "add", "alpha")
		if err != nil {
			t.Fatal(err)
		}
		raw := controlHandshake(t, site, hub.key.PublicKey(), token, newNodeKey(t))
		if !slices.Equal(raw.devices, []deviceEntry{entryFor(d)}) {
			t.Fatalf("first list %+v", raw.devices)
		}
		wantClosed(t, raw)
		if linked(hub, record.ID) {
			t.Fatal("link registered on a closed hub")
		}
	})
}

// writeDevicesFile replaces the server's devices.json with keys, as an
// edit by hand would. It goes past trust.MaxDevices, which AddDevice
// refuses.
func writeDevicesFile(t *testing.T, hub *Hub, keys []*seal.PrivateKey) {
	t.Helper()
	list := make([]trust.Device, 0, len(keys))
	for _, k := range keys {
		list = append(list, trust.Device{ID: k.PublicKey().DeviceID(), Name: "browser", PublicKey: k.PublicKey().Bytes(), Added: time.Now().UTC(), AddedBy: "test"})
	}
	b, err := json.Marshal(map[string]any{"devices": list})
	if err != nil {
		t.Fatal(err)
	}
	tmp := filepath.Join(hub.Dir, ".devices-test")
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, filepath.Join(hub.Dir, trust.DevicesFile)); err != nil {
		t.Fatal(err)
	}
}

// A devices.json with more devices than agents take counts as a failed
// read, and the log names the cause. One such read sends nothing. Two in
// a row send an empty list, so agents trust no device and stay linked. A
// list short enough goes out again.
func TestDevicesTooMany(t *testing.T) {
	hub := newTestHub(t)
	hub.devicePoll = time.Hour
	logs := &logBuffer{}
	hub.Logger = slog.New(slog.NewTextHandler(logs, nil))
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	d := pairWithServer(t, serverDevices(t, hub))
	record, token, err := Edit(hub.Dir, "add", "alpha")
	if err != nil {
		t.Fatal(err)
	}
	raw := controlHandshake(t, site, hub.key.PublicKey(), token, newNodeKey(t))
	waitFor(t, func() bool { return linked(hub, record.ID) })
	keys := []*seal.PrivateKey{d}
	for len(keys) <= trust.MaxDevices {
		k, err := seal.GenerateKey()
		if err != nil {
			t.Fatal(err)
		}
		keys = append(keys, k)
	}
	writeDevicesFile(t, hub, keys)
	w := hub.devices
	if w.poll(hub) {
		t.Fatal("one read of too many devices changed the list")
	}
	if !w.poll(hub) {
		t.Fatal("two reads of too many devices kept the list")
	}
	hub.notifyDevices()
	if got := raw.readDevices(t); got == nil || len(got) != 0 {
		t.Fatalf("list after too many devices %+v", got)
	}
	if !strings.Contains(logs.String(), "agents take at most 256") {
		t.Fatalf("log does not name the cause:\n%s", logs.String())
	}
	if !linked(hub, record.ID) {
		t.Fatal("too many devices ended the link")
	}
	writeDevicesFile(t, hub, keys[:trust.MaxDevices])
	if !w.poll(hub) {
		t.Fatal("a list short enough did not count as a change")
	}
	hub.notifyDevices()
	if got := raw.readDevices(t); len(got) != trust.MaxDevices || got[0] != entryFor(d) {
		t.Fatalf("list after a short enough read has %d devices", len(got))
	}
}

// The server's own endpoint tells the hub when it pairs or revokes a
// device. The hub reads devices.json at once, so a connected agent has
// the change long before the next poll.
func TestLocalDeviceChangesReachAgent(t *testing.T) {
	hub := newTestHub(t)
	// No poll comes during the test. Only the endpoint's report can move
	// the list.
	hub.devicePoll = time.Hour
	server := serverDevices(t, hub)
	local := sealed.New(node.Disabled{}, server, sealed.WithDevicesChanged(hub.DevicesChanged))
	localKey, err := local.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	hub.Local = local
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	a, record := newAgent(t, hub, site.URL, "alpha")
	_, set := withEndpoint(t, a)
	connectAgent(t, hub, site, a, record.ID)
	if n := deviceCount(set); n != 0 {
		t.Fatalf("agent holds %d devices before any pairing", n)
	}

	code, err := server.CreatePairing(trust.CLICreator)
	if err != nil {
		t.Fatal(err)
	}
	d := pairLocal(t, local, 1, code.Text)
	waitFor(t, func() bool { return deviceCount(set) == 1 })
	remote, _, _, _, err := hub.Resolve(record.ID)
	if err != nil {
		t.Fatal(err)
	}
	onAgent, err := openDevice(t, remote, 1, d, a.NodeKey)
	if err != nil {
		t.Fatalf("device paired on the server opens the agent: %v", err)
	}

	// The device revokes itself on the server. The agent drops it and
	// closes its socket.
	_, sess, err := openDeviceSession(t, local, 2, d, localKey)
	if err != nil {
		t.Fatal(err)
	}
	sendJSON(t, local, 2, sess, client.DeviceRevoke{Type: "device:revoke", ID: d.PublicKey().DeviceID()})
	waitFor(t, func() bool { return deviceCount(set) == 0 })
	onAgent.waitClosed(t)
}
