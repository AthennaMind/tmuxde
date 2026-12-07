package machine

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"tmuxde/internal/hub/admit"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
	"tmuxde/internal/update"
)

// newTestHub returns a hub with a fresh hub key and an empty registry.
func newTestHub(t testing.TB) *Hub {
	t.Helper()
	key, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	hub := NewHub(t.TempDir(), key)
	t.Cleanup(hub.Close)
	return hub
}

func waitFor(t *testing.T, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !check() {
		if time.Now().After(deadline) {
			t.Fatal("condition timed out")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func linked(hub *Hub, id string) bool {
	hub.mu.Lock()
	defer hub.mu.Unlock()
	return hub.links[id] != nil
}

func isAlert(err error, alert seal.Alert) bool {
	var pa *seal.PeerAlert
	return errors.As(err, &pa) && pa.Alert == alert
}

// newAgent registers a machine and returns an agent with its credential.
// It has no node, so it serves control and update streams only.
func newAgent(t *testing.T, hub *Hub, url, name string) (*Agent, Record) {
	t.Helper()
	record, token, err := Edit(hub.Dir, "add", name)
	if err != nil {
		t.Fatal(err)
	}
	return &Agent{
		URL:    url,
		Token:  token,
		HubKey: hub.key.PublicKey(),
		Info: Info{
			Hostname: name,
			Platform: "linux",
			Version:  "test",
			Features: []string{},
		},
	}, record
}

func connectAgent(t *testing.T, hub *Hub, site *httptest.Server, a *Agent, id string) context.CancelFunc {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = a.connect(ctx, site.Client())
	}()
	stop := func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("agent did not release streams on cancellation")
		}
	}
	t.Cleanup(stop)
	waitFor(t, func() bool { return linked(hub, id) })
	return stop
}

// connectOnce runs one agent connection to its end and returns why it
// ended.
func connectOnce(t *testing.T, a *Agent, site *httptest.Server) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	return a.connect(ctx, site.Client())
}

func wsURL(site *httptest.Server, path string) string {
	return "ws" + strings.TrimPrefix(site.URL, "http") + path
}

func dialControl(t *testing.T, site *httptest.Server, header http.Header) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), operationTimeout)
	defer cancel()
	c, resp, err := websocket.Dial(ctx, wsURL(site, AgentPath), &websocket.DialOptions{HTTPHeader: header})
	if resp != nil && resp.Body != nil {
		resp.Body.Close()
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.CloseNow() })
	c.SetReadLimit(controlLimit)
	return c
}

// rawControl is the agent side of a control link run by hand, so a test
// holds every frame.
type rawControl struct {
	c    *websocket.Conn
	sess *seal.Session
	// sent holds the hello, the confirm and the agent hello frame.
	sent  [][]byte
	reply []byte
}

func controlHandshake(t *testing.T, site *httptest.Server, hubKey *seal.PublicKey, token string) *rawControl {
	t.Helper()
	ctx := t.Context()
	c := dialControl(t, site, nil)
	ini, err := seal.NewControlInitiator(hubKey)
	if err != nil {
		t.Fatal(err)
	}
	defer ini.Close()
	hi := ini.Hello()
	if err := c.Write(ctx, websocket.MessageBinary, hi); err != nil {
		t.Fatal(err)
	}
	reply, err := readBinary(ctx, c)
	if err != nil {
		t.Fatal(err)
	}
	confirm, sess, err := ini.ReadReply(reply)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(sess.Close)
	if err := c.Write(ctx, websocket.MessageBinary, confirm); err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(agentHello{Token: token, hello: hello{Protocol: ProtocolVersion, Info: Info{Hostname: "raw", Features: []string{}}}})
	if err != nil {
		t.Fatal(err)
	}
	first, err := sess.Seal(b)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Write(ctx, websocket.MessageBinary, first); err != nil {
		t.Fatal(err)
	}
	var welcome hello
	if err := readSealed(ctx, c, sess, &welcome); err != nil {
		t.Fatal(err)
	}
	if welcome.Protocol != ProtocolVersion || welcome.Info.Hostname != "raw" {
		t.Fatalf("welcome = %+v", welcome)
	}
	return &rawControl{c: c, sess: sess, sent: [][]byte{hi, confirm, first}, reply: reply}
}

func closeReason(t *testing.T, err error) websocket.CloseError {
	t.Helper()
	var ce websocket.CloseError
	if !errors.As(err, &ce) {
		t.Fatalf("got %v, want a close frame", err)
	}
	return ce
}

func TestControlLink(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	a, record := newAgent(t, hub, site.URL, "alpha")
	stop := connectAgent(t, hub, site, a, record.ID)
	infos, err := hub.List()
	if err != nil || len(infos) != 1 || infos[0].ID != record.ID || !infos[0].Online || infos[0].Hostname != "alpha" {
		t.Fatalf("inventory = %+v, %v", infos, err)
	}
	// One link per machine.
	if err := connectOnce(t, a, site); closeReason(t, err).Reason != reasonConnected {
		t.Fatalf("second link: %v", err)
	}
	stop()
	waitFor(t, func() bool { return !linked(hub, record.ID) })
	// Rotation ends the link within the monitor interval.
	connectAgent(t, hub, site, a, record.ID)
	if _, _, err := Edit(hub.Dir, "rotate", record.ID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return !linked(hub, record.ID) })
}

// The hub reads its key once at start. After tmuxde machine hub-key
// rotate a running hub still proves the old key, so agents with old
// credentials connect. A hub started after the rotation refuses them with
// the node-key alert and takes credentials that pin the new key.
func TestHubKeyRotationNeedsRestart(t *testing.T) {
	dir := t.TempDir()
	store, err := trust.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	key, err := store.HubKey()
	if err != nil {
		t.Fatal(err)
	}
	running := NewHub(dir, key)
	t.Cleanup(running.Close)
	site := httptest.NewServer(running)
	t.Cleanup(site.Close)
	a, record := newAgent(t, running, site.URL, "alpha")
	_, rotated, err := store.RotateHubKey()
	if err != nil {
		t.Fatal(err)
	}
	stop := connectAgent(t, running, site, a, record.ID)
	stop()
	waitFor(t, func() bool { return !linked(running, record.ID) })
	site.Close()
	running.Close()

	loaded, err := store.HubKey()
	if err != nil || !loaded.PublicKey().Equal(rotated.PublicKey()) {
		t.Fatalf("restart loads another key: %v", err)
	}
	restarted := NewHub(dir, loaded)
	t.Cleanup(restarted.Close)
	next := httptest.NewServer(restarted)
	t.Cleanup(next.Close)
	a.URL = next.URL
	err = connectOnce(t, a, next)
	var refused *refusedError
	if !isAlert(err, seal.AlertNodeKey) || !errors.As(err, &refused) || !strings.Contains(refused.cause, "tmuxde machine rotate") {
		t.Fatalf("old credential after restart: %v", err)
	}
	a.HubKey = loaded.PublicKey()
	connectAgent(t, restarted, next, a, record.ID)
}

func TestControlRefusals(t *testing.T) {
	for _, tt := range []struct {
		name    string
		change  func(t *testing.T, hub *Hub, a *Agent, record Record)
		refused string
		alert   seal.Alert
	}{
		{
			name: "wrong hub key",
			change: func(t *testing.T, _ *Hub, a *Agent, _ Record) {
				other, err := seal.GenerateKey()
				if err != nil {
					t.Fatal(err)
				}
				a.HubKey = other.PublicKey()
			},
			refused: "hub key does not match",
			alert:   seal.AlertNodeKey,
		},
		{
			name:    "bad token",
			change:  func(_ *testing.T, _ *Hub, a *Agent, _ Record) { a.Token = secret() },
			refused: "rejected the agent token",
		},
		{
			name: "revoked machine",
			change: func(t *testing.T, hub *Hub, _ *Agent, record Record) {
				if _, _, err := Edit(hub.Dir, "revoke", record.ID); err != nil {
					t.Fatal(err)
				}
			},
			refused: "rejected the agent token",
		},
		{
			name:    "missing hub key",
			change:  func(_ *testing.T, _ *Hub, a *Agent, _ Record) { a.HubKey = nil },
			refused: "no hub key",
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			hub := newTestHub(t)
			site := httptest.NewServer(hub)
			t.Cleanup(site.Close)
			a, record := newAgent(t, hub, site.URL, "alpha")
			tt.change(t, hub, a, record)
			err := connectOnce(t, a, site)
			var refused *refusedError
			if !errors.As(err, &refused) || !strings.Contains(refused.cause, tt.refused) {
				t.Fatalf("got %v, want refused with %q", err, tt.refused)
			}
			if tt.alert != 0 && !isAlert(err, tt.alert) {
				t.Fatalf("got %v, want alert %s", err, tt.alert)
			}
			if strings.Contains(err.Error(), a.Token) {
				t.Fatal("error shows the token")
			}
			if linked(hub, record.ID) {
				t.Fatal("refused agent was linked")
			}
		})
	}
}

// A recorded handshake cannot be replayed: the reply carries a fresh
// encapsulation, so the old confirm fails and the token frame is never read.
func TestControlReplayedHello(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	record, token, err := Edit(hub.Dir, "add", "alpha")
	if err != nil {
		t.Fatal(err)
	}
	raw := controlHandshake(t, site, hub.key.PublicKey(), token)
	waitFor(t, func() bool { return linked(hub, record.ID) })
	raw.c.CloseNow()
	waitFor(t, func() bool { return !linked(hub, record.ID) })

	ctx := t.Context()
	c := dialControl(t, site, nil)
	if err := c.Write(ctx, websocket.MessageBinary, raw.sent[0]); err != nil {
		t.Fatal(err)
	}
	reply, err := readBinary(ctx, c)
	if err != nil {
		t.Fatal(err)
	}
	if h, _, err := seal.ParseFrame(reply); err != nil || h.Kind != seal.KindReply || bytes.Equal(reply, raw.reply) {
		t.Fatalf("replayed hello got %+v, %v", h, err)
	}
	for _, frame := range raw.sent[1:] {
		if err := c.Write(ctx, websocket.MessageBinary, frame); err != nil {
			break
		}
	}
	_, _, err = c.Read(ctx)
	if ce := closeReason(t, err); ce.Code != websocket.StatusPolicyViolation || ce.Reason != reasonHandshake {
		t.Fatalf("replay closed with %v", ce)
	}
	if linked(hub, record.ID) {
		t.Fatal("replayed handshake was linked")
	}
}

// Sockets waiting in their handshake are capped before the upgrade. One
// more gets 503 and the agent names the cause. A slot
// comes back when its handshake ends.
func TestControlPendingCap(t *testing.T) {
	hub := newTestHub(t)
	hub.pending = admit.NewGate(2)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	first := dialControl(t, site, nil)
	dialControl(t, site, nil)
	waitFor(t, func() bool { return hub.pending.Waiting() == 2 })

	a, record := newAgent(t, hub, site.URL, "alpha")
	err := connectOnce(t, a, site)
	var up *upgradeError
	if !errors.As(err, &up) || up.status != http.StatusServiceUnavailable || !strings.Contains(err.Error(), "too many agent handshakes") {
		t.Fatalf("got %v, want 503 with a cause", err)
	}
	var refused *refusedError
	if errors.As(err, &refused) {
		t.Fatal("a full gate counts as a lasting refusal")
	}
	first.CloseNow()
	waitFor(t, func() bool { return hub.pending.Waiting() == 1 })
	connectAgent(t, hub, site, a, record.ID)
	if hub.pending.Waiting() != 1 {
		t.Fatalf("Waiting = %d after a finished handshake, want 1", hub.pending.Waiting())
	}
}

// A hub from before wire version 2 answers 401 to an upgrade without a
// bearer. The agent logs that server and agent need the upgrade together
// and backs off.
func TestControlOldHub(t *testing.T) {
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		t.Error("agent sent a bearer")
	}))
	t.Cleanup(site.Close)
	key, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	a := &Agent{URL: site.URL, Token: secret(), HubKey: key.PublicKey()}
	err = connectOnce(t, a, site)
	var refused *refusedError
	if !errors.As(err, &refused) || !strings.Contains(refused.cause, "upgrade server and agent together") {
		t.Fatalf("got %v, want a refusal naming the upgrade", err)
	}
	if strings.Contains(err.Error(), a.Token) {
		t.Fatal("error shows the token")
	}
}

// Agents before wire version 2 send a bearer and a JSON text hello. They
// get a close reason they can log. Other text frames close as well.
func TestHubRefusesOldAgentWithReason(t *testing.T) {
	hub := newTestHub(t)
	_, token, err := Edit(hub.Dir, "add", "old")
	if err != nil {
		t.Fatal(err)
	}
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	ctx := t.Context()
	c := dialControl(t, site, http.Header{"Authorization": []string{"Bearer " + token}})
	if err := writeJSON(ctx, c, hello{Protocol: 1, Info: Info{Hostname: "old"}}); err != nil {
		t.Fatal(err)
	}
	_, _, err = c.Read(ctx)
	if ce := closeReason(t, err); ce.Code != websocket.StatusPolicyViolation || !strings.Contains(ce.Reason, "Agent protocol 1 is not supported") || len(ce.Reason) > 123 {
		t.Fatalf("got %v, want a policy close with a reason", ce)
	}
	c = dialControl(t, site, nil)
	if err := c.Write(ctx, websocket.MessageText, []byte("hello")); err != nil {
		t.Fatal(err)
	}
	_, _, err = c.Read(ctx)
	if ce := closeReason(t, err); ce.Code != websocket.StatusUnsupportedData || ce.Reason != reasonBinary {
		t.Fatalf("text frame closed with %v", ce)
	}
	// Another frame version gets the version alert.
	c = dialControl(t, site, nil)
	if err := c.Write(ctx, websocket.MessageBinary, append([]byte{1}, seal.AlertFrame(seal.ChannelControl, seal.AlertAuth)[1:]...)); err != nil {
		t.Fatal(err)
	}
	frame, err := readBinary(ctx, c)
	if err != nil || !bytes.Equal(frame, seal.AlertFrame(seal.ChannelControl, seal.AlertVersion)) {
		t.Fatalf("old frame version got %x, %v", frame, err)
	}
	hub.mu.Lock()
	links := len(hub.links)
	hub.mu.Unlock()
	if links != 0 {
		t.Fatal("old agent was linked")
	}
}

// Update state says why an older agent stays offline. Its bearer names the
// machine. A bearer that matches no machine marks nothing, and the mark
// ends once the agent links again.
func TestOldAgentUpdateState(t *testing.T) {
	hub := newTestHub(t)
	record, token, err := Edit(hub.Dir, "add", "old")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := Edit(hub.Dir, "add", "other"); err != nil {
		t.Fatal(err)
	}
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	ctx := t.Context()
	reason := func(id string) string {
		for _, target := range hub.UpdateTargets() {
			if info := target.Info(ctx); info.ID == id {
				return info.Reason
			}
		}
		t.Fatalf("no update target %s", id)
		return ""
	}
	for _, bearer := range []string{secret(), token} {
		c := dialControl(t, site, http.Header{"Authorization": []string{"Bearer " + bearer}})
		if err := writeJSON(ctx, c, hello{Protocol: 1, Info: Info{Hostname: "old"}}); err != nil {
			t.Fatal(err)
		}
		if _, _, err := c.Read(ctx); err == nil {
			t.Fatal("old agent stayed connected")
		}
	}
	waitFor(t, func() bool { return reason(record.ID) == outdatedReason })
	hub.mu.Lock()
	marked := len(hub.outdated)
	hub.mu.Unlock()
	if marked != 1 {
		t.Fatalf("%d machines marked, want 1", marked)
	}
	a, _ := newAgent(t, hub, site.URL, "new")
	a.Token = token
	connectAgent(t, hub, site, a, record.ID)
	if got := reason(record.ID); got == outdatedReason {
		t.Fatal("linked agent still marked outdated")
	}
}

// dialStream tries a stream upgrade and returns the socket or the HTTP
// status of the refusal.
func dialStream(t *testing.T, site *httptest.Server, header http.Header) (*websocket.Conn, int) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), operationTimeout)
	defer cancel()
	c, resp, err := websocket.Dial(ctx, wsURL(site, StreamPath), &websocket.DialOptions{HTTPHeader: header})
	if resp != nil && resp.Body != nil {
		resp.Body.Close()
	}
	if err != nil {
		if resp == nil {
			t.Fatal(err)
		}
		return nil, resp.StatusCode
	}
	t.Cleanup(func() { c.CloseNow() })
	return c, http.StatusSwitchingProtocols
}

// Stream upgrades carry the ticket only. A ticket works once.
func TestStreamTicketOnly(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	record, token, err := Edit(hub.Dir, "add", "alpha")
	if err != nil {
		t.Fatal(err)
	}
	raw := controlHandshake(t, site, hub.key.PublicKey(), token)
	waitFor(t, func() bool { return linked(hub, record.ID) })
	hub.mu.Lock()
	l := hub.links[record.ID]
	hub.mu.Unlock()
	type opened struct {
		s   *stream
		err error
	}
	done := make(chan opened, 1)
	go func() {
		s, err := l.open(t.Context(), "node")
		done <- opened{s, err}
	}()
	var inv invitation
	if err := readSealed(t.Context(), raw.c, raw.sess, &inv); err != nil {
		t.Fatal(err)
	}
	if inv.Kind != "node" || !validTicket(inv.Ticket) {
		t.Fatalf("invitation = %+v", inv)
	}
	for _, tt := range []struct {
		name   string
		header http.Header
		want   int
	}{
		{"no ticket", http.Header{}, http.StatusForbidden},
		{"bearer only", http.Header{"Authorization": []string{"Bearer " + token}}, http.StatusForbidden},
		{"malformed ticket", http.Header{ticketHeader: []string{"ticket"}}, http.StatusForbidden},
		{"upper case ticket", http.Header{ticketHeader: []string{strings.ToUpper(inv.Ticket)}}, http.StatusForbidden},
		{"unknown ticket", http.Header{ticketHeader: []string{secret()}}, http.StatusForbidden},
		{"browser origin", http.Header{ticketHeader: []string{inv.Ticket}, "Origin": []string{site.URL}}, http.StatusUnauthorized},
	} {
		if _, status := dialStream(t, site, tt.header); status != tt.want {
			t.Fatalf("%s: status %d, want %d", tt.name, status, tt.want)
		}
	}
	if _, status := dialStream(t, site, http.Header{ticketHeader: []string{inv.Ticket}}); status != http.StatusSwitchingProtocols {
		t.Fatalf("ticket refused with %d", status)
	}
	got := <-done
	if got.err != nil || got.s.ticket != inv.Ticket {
		t.Fatalf("open = %+v", got)
	}
	defer got.s.close()
	if _, status := dialStream(t, site, http.Header{ticketHeader: []string{inv.Ticket}}); status != http.StatusForbidden {
		t.Fatalf("used ticket answered %d", status)
	}
	hub.mu.Lock()
	left := len(hub.tickets)
	hub.mu.Unlock()
	if left != 0 {
		t.Fatalf("%d tickets left", left)
	}
}

// updateFixture is an agent updater. Stage keeps the archive it got.
type updateFixture struct {
	applies atomic.Int32
	stages  atomic.Int32
	mu      sync.Mutex
	archive []byte
}

func (f *updateFixture) Info(context.Context) update.Component {
	return update.Component{Kind: "agent", Arch: "amd64"}
}

func (f *updateFixture) Stage(_ context.Context, _ string, pkg update.Package) error {
	f.stages.Add(1)
	b, err := os.ReadFile(pkg.Archive)
	if err != nil {
		return err
	}
	f.mu.Lock()
	f.archive = b
	f.mu.Unlock()
	return nil
}

func (f *updateFixture) Apply(context.Context, string) error {
	f.applies.Add(1)
	return nil
}

func (f *updateFixture) Status(context.Context, string) (update.Result, error) {
	return update.Result{Phase: "updated"}, nil
}

func (f *updateFixture) Cancel(context.Context, string) error {
	return nil
}

func (f *updateFixture) staged() []byte {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.archive
}

// updateAgent readies a for update streams with fixture as its updater.
func updateAgent(t *testing.T, a *Agent, fixture *updateFixture) {
	t.Helper()
	info := fixture.Info(t.Context())
	a.Updater = fixture
	a.Info.Features = []string{update.Feature}
	a.Info.Update = &info
}

// signedPackage is the published v0.0.6 release metadata with a test
// archive of the given bytes. Verify accepts it offline.
func signedPackage(t *testing.T, archive []byte) update.Package {
	t.Helper()
	checksums, err := os.ReadFile(filepath.Join("..", "update", "testdata", "v0.0.6-checksums.txt"))
	if err != nil {
		t.Fatal(err)
	}
	bundle, err := os.ReadFile(filepath.Join("..", "update", "testdata", "v0.0.6-checksums.sigstore.json"))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "archive.tar.gz")
	if err := os.WriteFile(path, archive, 0o600); err != nil {
		t.Fatal(err)
	}
	return update.Package{
		Tag:       "v0.0.6",
		Asset:     update.Asset{Name: "tmuxde_0.0.6_linux_amd64.tar.gz", Size: int64(len(archive))},
		Checksums: checksums,
		Bundle:    bundle,
		Archive:   path,
	}
}

// testArchive is archive bytes built from marker. Chunks end in zero
// bytes, which a padding strip would lose.
func testArchive(marker string) []byte {
	b := []byte(strings.Repeat(marker, (2*chunkSize+5000)/len(marker)+1))[:2*chunkSize+5000]
	for _, end := range []int{chunkSize, 2 * chunkSize, len(b)} {
		clear(b[end-3 : end])
	}
	return b
}

// updateRoundTrip runs status, apply and stage through hub against an
// agent with fixture and checks the archive arrived intact.
func updateRoundTrip(t *testing.T, hub *Hub, fixture *updateFixture, archive []byte) {
	t.Helper()
	targets := hub.UpdateTargets()
	if len(targets) != 1 || !targets[0].Info(t.Context()).Online {
		t.Fatalf("update targets = %+v", targets)
	}
	target := targets[0]
	result, err := target.Status(t.Context(), "transaction")
	if err != nil || result.Phase != "updated" {
		t.Fatalf("status = %+v, %v", result, err)
	}
	if err := target.Apply(t.Context(), "transaction"); err != nil || fixture.applies.Load() != 1 {
		t.Fatalf("apply = %v, %d applies", err, fixture.applies.Load())
	}
	if err := target.Stage(t.Context(), "transaction", signedPackage(t, archive)); err != nil {
		t.Fatal(err)
	}
	if got := fixture.staged(); !bytes.Equal(got, archive) {
		t.Fatalf("agent staged %d bytes, want %d", len(got), len(archive))
	}
}

func TestUpdateStreamSealed(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	a, record := newAgent(t, hub, site.URL, "updater")
	fixture := &updateFixture{}
	updateAgent(t, a, fixture)
	connectAgent(t, hub, site, a, record.ID)
	updateRoundTrip(t, hub, fixture, testArchive("update-archive-marker "))
}
