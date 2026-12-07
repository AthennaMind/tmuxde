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

// testAgent is an agent with its own trust store and one paired device.
type testAgent struct {
	*Agent
	store  *trust.Store
	device *seal.PrivateKey
	key    *seal.PublicKey
}

// sealedNode puts a sealed endpoint with a fresh trust store in front of
// n and pairs one device with it.
func sealedNode(t *testing.T, n node.Node, name string) (*sealed.Endpoint, *trust.Store, *seal.PrivateKey, *seal.PublicKey) {
	t.Helper()
	store, err := trust.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ep := sealed.New(n, store, sealed.WithName(name), sealed.WithPollInterval(50*time.Millisecond))
	key, err := ep.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	device, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddDevice(device.PublicKey(), "test browser", "test"); err != nil {
		t.Fatal(err)
	}
	return ep, store, device, key
}

func startAgent(t *testing.T, hub *Hub, site *httptest.Server, n *local.Node, name string) (Record, *testAgent, context.CancelFunc) {
	t.Helper()
	record, token, err := Edit(hub.Dir, "add", name)
	if err != nil {
		t.Fatal(err)
	}
	ep, store, device, key := sealedNode(t, n, name)
	a := &Agent{
		URL:    site.URL,
		Token:  token,
		HubKey: hub.key.PublicKey(),
		Node:   ep,
		Info: Info{
			Hostname: name,
			Platform: "linux",
			Version:  "test",
			Features: []string{},
		},
	}
	stop := connectAgent(t, hub, site, a, record.ID)
	return record, &testAgent{Agent: a, store: store, device: device, key: key}, stop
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

	// A device paired with alpha is unknown to beta.
	stray, err := seal.NewDeviceInitiator(agentA.device, agentB.key)
	if err != nil {
		t.Fatal(err)
	}
	defer stray.Close()
	strayConn := openBrowser(t, nodes[1], 7)
	if err := nodes[1].HandleSealed(ctx, 7, stray.Hello()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := stray.ReadReply(strayConn.next(t)); !isAlert(err, seal.AlertUnknownDevice) {
		t.Fatalf("other machine's device: %v", err)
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

	// Revoking the device on the agent closes its socket.
	if _, err := agentA.store.RevokeDevice(agentA.device.PublicKey().DeviceID()); err != nil {
		t.Fatal(err)
	}
	conns[0].waitClosed(t)
	if _, err := agentA.store.AddDevice(agentA.device.PublicKey(), "test browser", "test"); err != nil {
		t.Fatal(err)
	}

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

// Pairing runs end to end through the hub, which copies frames it cannot
// read. The browser then connects in device mode.
func TestIntegrationRemotePairing(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewTLSServer(hub)
	t.Cleanup(site.Close)
	n, _ := realNode(t)
	record, agent, _ := startAgent(t, hub, site, n, "alpha")
	remote, _, _, _, err := hub.Resolve(record.ID)
	if err != nil {
		t.Fatal(err)
	}
	created, err := agent.store.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	code, err := seal.ParsePairCode(created.Text)
	if err != nil {
		t.Fatal(err)
	}
	ini, err := seal.NewPairInitiator(code)
	if err != nil {
		t.Fatal(err)
	}
	defer ini.Close()
	conn := openBrowser(t, remote, 1)
	if err := remote.HandleSealed(t.Context(), 1, ini.Hello()); err != nil {
		t.Fatal(err)
	}
	confirm, _, err := ini.ReadReply(conn.next(t))
	if err != nil {
		t.Fatal(err)
	}
	if err := remote.HandleSealed(t.Context(), 1, confirm); err != nil {
		t.Fatal(err)
	}
	sess, err := ini.ReadConfirm(conn.next(t))
	if err != nil {
		t.Fatal(err)
	}
	defer sess.Close()
	plaintext, err := sess.Open(conn.next(t))
	if err != nil {
		t.Fatal(err)
	}
	var pairNode struct {
		Type      string `json:"type"`
		PublicKey []byte `json:"publicKey"`
		Name      string `json:"name"`
	}
	if err := json.Unmarshal(plaintext, &pairNode); err != nil {
		t.Fatal(err)
	}
	if pairNode.Type != "pair:node" || pairNode.Name != "alpha" || !bytes.Equal(pairNode.PublicKey, agent.key.Bytes()) {
		t.Fatalf("pair:node = %+v", pairNode)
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
	if err := remote.HandleSealed(t.Context(), 1, frame); err != nil {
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
	// The agent ends the stream, and with it the browser socket.
	conn.waitClosed(t)
	if conn.rawContains("pair:") || conn.rawContains(created.Text) {
		t.Fatal("pairing plaintext crossed the hub")
	}

	paired, sink := dialDevice(t, remote, 2, device, agent.key)
	if err := paired.Handle(t, &client.SessionList{Type: "session:list"}); err != nil {
		t.Fatal(err)
	}
	receive(t, sink, "session:list")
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
