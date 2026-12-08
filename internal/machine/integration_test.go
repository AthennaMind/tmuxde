//go:build integration

package machine

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"tmuxde/internal/config"
	"tmuxde/internal/hub/filehttp"
	"tmuxde/internal/node"
	"tmuxde/internal/node/local"
	"tmuxde/internal/node/sealed"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

type messageSink chan server.Message

func (s messageSink) Send(ctx context.Context, msg server.Message) error {
	select {
	case s <- msg:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func receive(t *testing.T, sink messageSink, kind string) server.Message {
	t.Helper()
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	for {
		select {
		case msg := <-sink:
			if msg.WireType() == kind {
				return msg
			}
			if msg.WireType() == "error" {
				t.Fatalf("unexpected response: %+v", msg)
			}
		case <-timer.C:
			t.Fatalf("timeout waiting for %s", kind)
		}
	}
}

func realNode(t *testing.T) (*local.Node, string) {
	t.Helper()
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Fatal("integration test requires tmux")
	}
	root := t.TempDir()
	socket := filepath.Join(root, "tmux.sock")
	n := local.New(config.Config{
		Home:             root,
		ConfigDir:        filepath.Join(root, "state"),
		AllowedPaths:     []string{root},
		TmuxSocket:       socket,
		TmuxDefaultShell: "/bin/sh",
		TmuxLauncher:     "none",
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err := n.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		n.Stop()
		_ = exec.Command("tmux", "-S", socket, "kill-server").Run()
	})
	return n, root
}

// testAgent is an agent as tmuxde agent runs it: a node key in its own
// trust store and the devices paired with the server in memory. device is
// one device paired with the server.
type testAgent struct {
	*Agent
	store   *trust.Store
	devices *trust.DeviceSet
	device  *seal.PrivateKey
	key     *seal.PublicKey
}

// sealedNode gives a the sealed endpoint of an agent in front of n: a
// fresh node key, and the devices the hub sends. It pairs one new device
// with the server in hub.Dir, never with the agent.
func sealedNode(t *testing.T, hub *Hub, a *Agent, n node.Node, name string) *testAgent {
	t.Helper()
	store, err := trust.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	set := &trust.DeviceSet{}
	ep := sealed.New(n, store, sealed.WithName(name), sealed.WithPollInterval(50*time.Millisecond), sealed.WithReadOnlyDevices(set))
	key, err := ep.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	device, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := serverDevices(t, hub).AddDevice(device.PublicKey(), "test browser", "test"); err != nil {
		t.Fatal(err)
	}
	a.Node, a.NodeKey, a.Devices = ep, key, set
	return &testAgent{Agent: a, store: store, devices: set, device: device, key: key}
}

// waitDevice waits until the hub sent the agent its device.
func (a *testAgent) waitDevice(t *testing.T) {
	t.Helper()
	waitFor(t, func() bool {
		_, err := a.devices.Device(a.device.PublicKey().DeviceID())
		return err == nil
	})
}

func startAgent(t *testing.T, hub *Hub, site *httptest.Server, n *local.Node, name string) (Record, *testAgent, context.CancelFunc) {
	t.Helper()
	a, record := newAgent(t, hub, site.URL, name)
	agent := sealedNode(t, hub, a, n, name)
	stop := connectAgent(t, hub, site, a, record.ID)
	agent.waitDevice(t)
	return record, agent, stop
}

// browserConn drives one sealed connection as a paired browser does. It
// is the frame sink the endpoint writes to. It keeps every raw frame in
// both directions, so tests can check that no plaintext crossed the hub.
type browserConn struct {
	n      node.Sealed
	id     node.ConnID
	sess   *seal.Session
	frames chan []byte
	closed chan struct{}
	once   sync.Once

	mu  sync.Mutex
	raw [][]byte
}

func (b *browserConn) SendFrame(ctx context.Context, frame []byte) error {
	b.mu.Lock()
	b.raw = append(b.raw, bytes.Clone(frame))
	b.mu.Unlock()
	select {
	case b.frames <- frame:
		return nil
	case <-b.closed:
		return errors.New("browser socket closed")
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (b *browserConn) Close() { b.once.Do(func() { close(b.closed) }) }

// rawContains reports whether any frame that crossed the hub holds marker.
func (b *browserConn) rawContains(marker string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, f := range b.raw {
		if bytes.Contains(f, []byte(marker)) {
			return true
		}
	}
	return false
}

func (b *browserConn) next(t *testing.T) []byte {
	t.Helper()
	select {
	case f := <-b.frames:
		return f
	case <-b.closed:
		// A node sends its last frame before it closes the socket.
		select {
		case f := <-b.frames:
			return f
		default:
		}
		t.Fatal("socket closed")
	case <-time.After(5 * time.Second):
		t.Fatal("timeout waiting for a frame")
	}
	return nil
}

func openBrowser(t *testing.T, n node.Sealed, id node.ConnID) *browserConn {
	t.Helper()
	b := &browserConn{n: n, id: id, frames: make(chan []byte, 256), closed: make(chan struct{})}
	if err := n.OpenSealed(t.Context(), id, b); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { n.CloseSealed(id) })
	return b
}

// dial runs a device handshake with the agent's paired device on n and
// decodes later frames into a message sink.
func (a *testAgent) dial(t *testing.T, n node.Sealed, id node.ConnID) (*browserConn, messageSink) {
	t.Helper()
	return dialDevice(t, n, id, a.device, a.key)
}

func dialDevice(t *testing.T, n node.Sealed, id node.ConnID, device *seal.PrivateKey, key *seal.PublicKey) (*browserConn, messageSink) {
	t.Helper()
	ini, err := seal.NewDeviceInitiator(device, key)
	if err != nil {
		t.Fatal(err)
	}
	defer ini.Close()
	b := openBrowser(t, n, id)
	if err := n.HandleSealed(t.Context(), id, ini.Hello()); err != nil {
		t.Fatal(err)
	}
	confirm, sess, err := ini.ReadReply(b.next(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(sess.Close)
	b.sess = sess
	if err := n.HandleSealed(t.Context(), id, confirm); err != nil {
		t.Fatal(err)
	}
	sink := make(messageSink, 256)
	go func() {
		for {
			var frame []byte
			select {
			case frame = <-b.frames:
			case <-b.closed:
				return
			}
			plaintext, err := sess.Open(frame)
			if err != nil {
				return
			}
			msg, err := server.Decode(plaintext)
			if err != nil {
				return
			}
			if hubOwnedServer(msg.WireType()) {
				return
			}
			sink <- msg
		}
	}()
	return b, sink
}

// hubOwnedServer is the browser rule: these types never come over N.
func hubOwnedServer(kind string) bool {
	return strings.HasPrefix(kind, "auth:") || strings.HasPrefix(kind, "dictation:") ||
		strings.HasPrefix(kind, "settings:") || kind == "server:info" || kind == "pong"
}

// Handle seals msg and passes it on.
func (b *browserConn) Handle(t *testing.T, msg client.Message) error {
	t.Helper()
	data, err := protocol.Encode(msg)
	if err != nil {
		t.Fatal(err)
	}
	frame, err := b.sess.Seal(data)
	if err != nil {
		t.Fatal(err)
	}
	b.mu.Lock()
	b.raw = append(b.raw, bytes.Clone(frame))
	b.mu.Unlock()
	return b.n.HandleSealed(t.Context(), b.id, frame)
}

func (b *browserConn) isClosed() bool {
	select {
	case <-b.closed:
		return true
	default:
		return false
	}
}

func (b *browserConn) waitClosed(t *testing.T) {
	t.Helper()
	select {
	case <-b.closed:
	case <-time.After(5 * time.Second):
		t.Fatal("socket stayed open")
	}
}

func TestIntegrationTwoAgentsAndReconnect(t *testing.T) {
	hub := newTestHub(t)
	mux := http.NewServeMux()
	mux.Handle("/", hub)
	files := sealedFileHandler(hub)
	mux.Handle(filehttp.Path, files)
	site := httptest.NewTLSServer(mux)
	t.Cleanup(site.Close)

	first, firstRoot := realNode(t)
	second, secondRoot := realNode(t)
	a, agentA, stopA := startAgent(t, hub, site, first, "alpha")
	b, agentB, _ := startAgent(t, hub, site, second, "beta")
	ctx := t.Context()
	nodes := make([]node.Sealed, 0, 2)
	conns := make([]*browserConn, 0, 2)
	sinks := make([]messageSink, 0, 2)
	for i, record := range []Record{a, b} {
		n, _, _, _, err := hub.Resolve(record.ID)
		if err != nil {
			t.Fatal(err)
		}
		conn, sink := []*testAgent{agentA, agentB}[i].dial(t, n, 1)
		nodes = append(nodes, n)
		conns = append(conns, conn)
		sinks = append(sinks, sink)
		name := "dev"
		if err := conn.Handle(t, &client.SessionCreate{Type: "session:create", Name: &name}); err != nil {
			t.Fatal(err)
		}
		created := receive(t, sink, "session:created").(*server.SessionCreated)
		if created.Session.Name != "dev" {
			t.Fatalf("wrong session: %+v", created)
		}
		capture := true
		if err := conn.Handle(t, &client.SessionAttach{
			Type:    "session:attach",
			Name:    "dev",
			Capture: &capture,
			Size:    &protocol.TerminalSize{Cols: 80, Rows: 24},
		}); err != nil {
			t.Fatal(err)
		}
		receive(t, sink, "session:attached")
	}

	// Devices pair with the server once. Every agent trusts them, so the
	// device that came with alpha opens beta too.
	shared, sharedSink := dialDevice(t, nodes[1], 8, agentA.device, agentB.key)
	if err := shared.Handle(t, &client.SessionList{Type: "session:list"}); err != nil {
		t.Fatal(err)
	}
	receive(t, sharedSink, "session:list")
	// A device the server never paired is unknown to every agent.
	strayKey, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	stray, err := seal.NewDeviceInitiator(strayKey, agentB.key)
	if err != nil {
		t.Fatal(err)
	}
	defer stray.Close()
	strayConn := openBrowser(t, nodes[1], 7)
	if err := nodes[1].HandleSealed(ctx, 7, stray.Hello()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := stray.ReadReply(strayConn.next(t)); !isAlert(err, seal.AlertUnknownDevice) {
		t.Fatalf("device the server never paired: %v", err)
	}
	strayConn.waitClosed(t)

	// Both tmux servers start with the same pane identity. Requests still route
	// through distinct agent streams even when browser connection IDs match.
	for i, record := range []Record{a, b} {
		output, err := exec.Command("tmux", "-S", filepath.Join([]string{firstRoot, secondRoot}[i], "tmux.sock"), "list-panes", "-t", "dev", "-F", "#{pane_id}").Output()
		if err != nil || strings.TrimSpace(string(output)) != "%0" {
			t.Fatalf("%s pane: %q, %v", record.Name, output, err)
		}
	}

	if err := conns[0].Handle(t, &client.TerminalInput{
		Type: "terminal:input",
		Data: "printf alpha > machine-marker\r",
	}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		data, err := os.ReadFile(filepath.Join(firstRoot, "machine-marker"))
		return err == nil && string(data) == "alpha"
	})
	if _, err := os.Stat(filepath.Join(secondRoot, "machine-marker")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("terminal input crossed machine boundary")
	}
	// The hub copied only ciphertext.
	if conns[0].rawContains("machine-marker") || conns[0].rawContains("session:attached") {
		t.Fatal("plaintext crossed the hub")
	}

	payload := bytes.Repeat([]byte("remote-file\n"), 20000)
	path := filepath.Join(firstRoot, "data.txt")
	if err := os.WriteFile(path, payload, 0600); err != nil {
		t.Fatal(err)
	}
	// Chunks 1 and 2 of the sealed file, as a media range read asks.
	opened := openSealed(t, conns[0], sinks[0], path)
	chunk := int64(seal.SealedChunkSize)
	code, got := fetchSealed(t, site, files, a.ID, opened.FileID, fmt.Sprintf("bytes=%d-%d", chunk, 3*chunk-1))
	if code != http.StatusPartialContent {
		t.Fatalf("range download: status %d", code)
	}
	plain := openChunks(t, opened, got, 1)
	if !bytes.Equal(plain, payload[seal.FileChunkSize:3*seal.FileChunkSize]) {
		t.Fatalf("range download: %d plaintext bytes differ", len(plain))
	}
	// Another machine does not know the file ID.
	if code, _ := fetchSealed(t, site, files, b.ID, opened.FileID, ""); code != http.StatusNotFound {
		t.Fatalf("file ID on another machine: status %d", code)
	}
	_, otherFiles, _, _, err := hub.Resolve(b.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := otherFiles.OpenSealedFile(ctx, opened.FileID); !errors.Is(err, node.ErrNotFound) {
		t.Fatalf("other machine must not know the file, got %v", err)
	}

	// Uploads use their own connection and commit only after final acknowledgement.
	upload, uploadSink := agentA.dial(t, nodes[0], 42)
	target := filepath.Join(firstRoot, "upload.bin")
	if err := os.WriteFile(target, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	ack := true
	sendChunk := func(data []byte, final bool) {
		t.Helper()
		if err := upload.Handle(t, &client.FileUpload{
			Type: "file:upload", Path: target, Content: base64.StdEncoding.EncodeToString(data), Final: final, Ack: &ack,
		}); err != nil {
			t.Fatal(err)
		}
		result := receive(t, uploadSink, "file:op:result").(*server.FileOpResult)
		if !result.Success || result.Final == nil || *result.Final != final {
			t.Fatalf("upload response: %+v", result)
		}
	}
	sendChunk(payload[:100000], false)
	if data, err := os.ReadFile(target); err != nil || string(data) != "original" {
		t.Fatalf("partial upload touched target: %q %v", data, err)
	}
	nodes[0].CloseSealed(42)
	waitFor(t, func() bool {
		matches, _ := filepath.Glob(filepath.Join(firstRoot, ".upload.bin.tmuxde-upload-*"))
		return len(matches) == 0
	})
	if data, err := os.ReadFile(target); err != nil || string(data) != "original" {
		t.Fatalf("cancel touched target: %q %v", data, err)
	}
	upload, uploadSink = agentA.dial(t, nodes[0], 42)
	sendChunk(payload[:100000], false)
	sendChunk(payload[100000:], true)
	nodes[0].CloseSealed(42)
	if data, err := os.ReadFile(target); err != nil || !bytes.Equal(data, payload) {
		t.Fatalf("uploaded bytes: %d %v", len(data), err)
	}
	if upload.rawContains("remote-file") || upload.rawContains(target) {
		t.Fatal("upload plaintext crossed the hub")
	}
	if _, err := os.Stat(filepath.Join(secondRoot, "upload.bin")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("upload crossed machines")
	}
	uploaded := openSealed(t, conns[0], sinks[0], target)
	code, got = fetchSealed(t, site, files, a.ID, uploaded.FileID, "")
	if code != http.StatusOK || !bytes.Equal(openChunks(t, uploaded, got, 0), payload) {
		t.Fatalf("uploaded download: status %d, %d sealed bytes", code, len(got))
	}

	// Revoking the device on the server closes its sockets on every agent.
	serverStore := serverDevices(t, hub)
	if _, err := serverStore.RevokeDevice(agentA.device.PublicKey().DeviceID()); err != nil {
		t.Fatal(err)
	}
	conns[0].waitClosed(t)
	shared.waitClosed(t)
	if conns[1].isClosed() {
		t.Fatal("revoking alpha's device closed beta's")
	}
	if _, err := serverStore.AddDevice(agentA.device.PublicKey(), "test browser", "test"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		n, _ := agentA.devices.DeviceCount()
		return n == 2
	})

	stopA()
	waitFor(t, func() bool {
		_, _, _, _, err := hub.Resolve(a.ID)
		return err != nil
	})
	// Agent loss closes attachments, not the tmux server or session.
	if err := exec.Command("tmux", "-S", filepath.Join(firstRoot, "tmux.sock"), "has-session", "-t", "dev").Run(); err != nil {
		t.Fatalf("session lost with agent: %v", err)
	}
	connectAgent(t, hub, site, agentA.Agent, a.ID)
	n, _, _, _, err := hub.Resolve(a.ID)
	if err != nil {
		t.Fatal(err)
	}
	conn, sink := agentA.dial(t, n, 1)
	if err := conn.Handle(t, &client.SessionList{Type: "session:list"}); err != nil {
		t.Fatal(err)
	}
	list := receive(t, sink, "session:list").(*server.SessionList)
	if len(list.Sessions) != 1 || list.Sessions[0].Name != "dev" {
		t.Fatalf("sessions after reconnect: %+v", list.Sessions)
	}
	if _, _, err := Edit(hub.Dir, "revoke", b.ID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		hub.mu.Lock()
		defer hub.mu.Unlock()
		return hub.links[b.ID] == nil
	})
	// The end of the agent stream closes the browser socket.
	select {
	case <-conns[1].closed:
	case <-time.After(time.Second):
		t.Fatal("revoked machine kept browser stream alive")
	}
	select {
	case <-nodes[1].(*remote).Done(1):
	case <-time.After(time.Second):
		t.Fatal("revoked machine kept its node stream")
	}
}

// pairNode is the first pair mode message of a node.
type pairNode struct {
	Type      string `json:"type"`
	PublicKey []byte `json:"publicKey"`
	Name      string `json:"name"`
}

// pairWith runs a pairing with code text on n, as the pairing dialog does,
// for a new device named Phone. It returns the device, the pair:node
// message and the raw frames, or the error of the confirm.
func pairWith(t *testing.T, n node.Sealed, id node.ConnID, text string) (*seal.PrivateKey, pairNode, *browserConn, error) {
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
	conn := openBrowser(t, n, id)
	if err := n.HandleSealed(t.Context(), id, ini.Hello()); err != nil {
		t.Fatal(err)
	}
	confirm, _, err := ini.ReadReply(conn.next(t))
	if err != nil {
		t.Fatal(err)
	}
	if err := n.HandleSealed(t.Context(), id, confirm); err != nil {
		t.Fatal(err)
	}
	sess, err := ini.ReadConfirm(conn.next(t))
	if err != nil {
		return nil, pairNode{}, conn, err
	}
	defer sess.Close()
	plaintext, err := sess.Open(conn.next(t))
	if err != nil {
		t.Fatal(err)
	}
	var hello pairNode
	if err := json.Unmarshal(plaintext, &hello); err != nil {
		t.Fatal(err)
	}
	device, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(map[string]any{"type": "pair:device", "publicKey": device.PublicKey().Bytes(), "name": "Phone"})
	if err != nil {
		t.Fatal(err)
	}
	frame, err := sess.Seal(data)
	if err != nil {
		t.Fatal(err)
	}
	if err := n.HandleSealed(t.Context(), id, frame); err != nil {
		t.Fatal(err)
	}
	plaintext, err = sess.Open(conn.next(t))
	if err != nil {
		t.Fatal(err)
	}
	var done map[string]string
	if err := json.Unmarshal(plaintext, &done); err != nil {
		t.Fatal(err)
	}
	if done["type"] != "pair:done" || done["deviceId"] != device.PublicKey().DeviceID() {
		t.Fatalf("pair:done = %v", done)
	}
	conn.waitClosed(t)
	return device, hello, conn, nil
}

// A browser pairs once, with the server. It reads the agent's node key
// from the server and then opens the agent, which never paired it. A code
// from the agent's own config dir pairs nothing: the agent gives every
// pair hello the decoy reply.
func TestIntegrationPairWithServerOnly(t *testing.T) {
	hub := newTestHub(t)
	serverStore := serverDevices(t, hub)
	local := sealed.New(node.Disabled{}, serverStore, sealed.WithName("server"), sealed.WithNodeKeys(hub.NodeKeys))
	serverKey, err := local.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	hub.Local = local
	site := httptest.NewTLSServer(hub)
	t.Cleanup(site.Close)
	n, _ := realNode(t)
	record, agent, _ := startAgent(t, hub, site, n, "alpha")
	remote, _, _, _, err := hub.Resolve(record.ID)
	if err != nil {
		t.Fatal(err)
	}

	stale, err := agent.store.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, conn, err := pairWith(t, remote, 1, stale.Text); !isAlert(err, seal.AlertBadCode) {
		t.Fatalf("pairing with the agent: %v", err)
	} else {
		conn.waitClosed(t)
	}
	if p, err := agent.store.LookupPairing(stale.ID); err != nil || p.Attempts != 0 {
		t.Fatalf("agent code after a refused pairing: %+v, %v", p, err)
	}

	created, err := serverStore.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	device, hello, conn, err := pairWith(t, local, 2, created.Text)
	if err != nil {
		t.Fatal(err)
	}
	if hello.Type != "pair:node" || hello.Name != "server" || !bytes.Equal(hello.PublicKey, serverKey.Bytes()) {
		t.Fatalf("pair:node = %+v", hello)
	}
	if conn.rawContains(created.Text) {
		t.Fatal("pairing code crossed in plaintext")
	}

	// The paired browser reads the agent's node key from the server.
	keys, sink := dialDevice(t, local, 3, device, serverKey)
	if err := keys.Handle(t, &client.NodeKeyList{Type: "node-key:list"}); err != nil {
		t.Fatal(err)
	}
	listed := receive(t, sink, "node-key:listed").(*server.NodeKeyListed)
	if len(listed.Keys) != 1 || listed.Keys[0].MachineID != record.ID || listed.Keys[0].Name != "alpha" {
		t.Fatalf("node-key:listed = %+v", listed.Keys)
	}
	raw, err := base64.StdEncoding.DecodeString(listed.Keys[0].PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	pinned, err := seal.ParsePublicKey(raw)
	if err != nil || !pinned.Equal(agent.key) {
		t.Fatalf("listed node key is not the agent's: %v", err)
	}

	// The hub sends the new device to the agent. The agent accepts it.
	waitFor(t, func() bool {
		_, err := agent.devices.Device(device.PublicKey().DeviceID())
		return err == nil
	})
	paired, pairedSink := dialDevice(t, remote, 4, device, pinned)
	if err := paired.Handle(t, &client.SessionList{Type: "session:list"}); err != nil {
		t.Fatal(err)
	}
	receive(t, pairedSink, "session:list")
	if paired.rawContains("session:list") {
		t.Fatal("plaintext crossed the hub")
	}
}

// Separate tmux servers reuse pane IDs. Search must return each machine's
// own history over its inventory stream, without attaching either terminal.
func TestIntegrationRemoteTerminalSearch(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewTLSServer(hub)
	t.Cleanup(site.Close)
	for _, name := range []string{"alpha", "beta"} {
		n, root := realNode(t)
		script := filepath.Join(root, "output.sh")
		if err := os.WriteFile(script, []byte("printf 'search-marker-"+name+"\\n'\nexec sleep 3600\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		socket := filepath.Join(root, "tmux.sock")
		if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", "same", "sh "+script).CombinedOutput(); err != nil {
			t.Fatalf("fixture: %s, %v", out, err)
		}
		waitFor(t, func() bool {
			out, err := exec.Command("tmux", "-S", socket, "capture-pane", "-p", "-t", "same").Output()
			return err == nil && strings.Contains(string(out), "search-marker-")
		})
		record, agent, _ := startAgent(t, hub, site, n, name)
		remote, _, _, _, err := hub.Resolve(record.ID)
		if err != nil {
			t.Fatal(err)
		}
		conn, sink := agent.dial(t, remote, 1)
		if err := conn.Handle(t, &client.TerminalSearch{
			Type: "terminal:search", RequestID: "same-request", Query: "search-marker-",
		}); err != nil {
			t.Fatal(err)
		}
		reply := receive(t, sink, "terminal:search:result").(*server.TerminalSearchResult)
		if reply.Error != nil || reply.Partial || len(reply.Matches) != 1 || reply.Matches[0].PaneID != "%0" || reply.Matches[0].Text != "search-marker-"+name {
			t.Fatalf("%s search crossed machine boundary: %+v", name, reply)
		}
		if conn.rawContains("search-marker-") {
			t.Fatalf("%s search plaintext crossed the hub", name)
		}
	}
}

func TestIntegrationRegistryAndAuthentication(t *testing.T) {
	hub := newTestHub(t)
	record, token, err := Edit(hub.Dir, "add", "machine")
	if err != nil {
		t.Fatal(err)
	}
	state, err := os.ReadFile(filepath.Join(hub.Dir, "machines.json"))
	if err != nil || bytes.Contains(state, []byte(token)) {
		t.Fatal("registry contains plaintext credential or cannot be read")
	}
	// A bearer token opens nothing: browser origins are refused, and a
	// stream upgrade needs its ticket whatever else it carries.
	browserToken := strings.Repeat("b", 32)
	for _, test := range []struct {
		path   string
		token  string
		origin string
		want   int
	}{
		{AgentPath, browserToken, "https://tmuxde.example", http.StatusUnauthorized},
		{StreamPath, "", "https://tmuxde.example", http.StatusUnauthorized},
		{StreamPath, token, "", http.StatusForbidden},
		{StreamPath, browserToken, "", http.StatusForbidden},
	} {
		req := httptest.NewRequest(http.MethodGet, test.path, nil)
		req.Header.Set("Authorization", "Bearer "+test.token)
		if test.origin != "" {
			req.Header.Set("Origin", test.origin)
		}
		res := httptest.NewRecorder()
		hub.ServeHTTP(res, req)
		if res.Code != test.want {
			t.Fatalf("%s status %d, want %d", test.path, res.Code, test.want)
		}
		if strings.Contains(res.Body.String(), record.Hash) || strings.Contains(res.Body.String(), token) {
			t.Fatal("HTTP response exposed credential")
		}
	}
	_, replacement, err := Edit(hub.Dir, "rotate", record.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := hub.record(token); err == nil {
		t.Fatal("old token accepted after rotation")
	}
	if _, err := hub.record(replacement); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Edit(hub.Dir, "revoke", record.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := hub.record(replacement); err == nil {
		t.Fatal("revoked token accepted")
	}
}
