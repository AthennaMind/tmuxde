package machine

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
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

// newTestHub returns a hub with a fresh hub key and an empty registry. It
// reads devices.json often, so a device paired with the server reaches
// agents at once. Tests that poll by hand set devicePoll again.
func newTestHub(t testing.TB) *Hub {
	t.Helper()
	key, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	hub := NewHub(t.TempDir(), key)
	hub.devicePoll = 20 * time.Millisecond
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

// newNodeKey returns a fresh public node key for an agent.
func newNodeKey(t testing.TB) *seal.PublicKey {
	t.Helper()
	key, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	return key.PublicKey()
}

// newAgent registers a machine and returns an agent with its credential
// and a fresh node key. It has no node, so it serves control and update
// streams only.
func newAgent(t *testing.T, hub *Hub, url, name string) (*Agent, Record) {
	t.Helper()
	record, token, err := Edit(hub.Dir, "add", name)
	if err != nil {
		t.Fatal(err)
	}
	return &Agent{
		URL:     url,
		Token:   token,
		HubKey:  hub.key.PublicKey(),
		NodeKey: newNodeKey(t),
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
	// devices is the first device list, the frame after the welcome.
	devices []deviceEntry
}

// controlHandshake runs a control link by hand as the agent with token and
// nodeKey, up to the welcome and the first device list.
func controlHandshake(t *testing.T, site *httptest.Server, hubKey *seal.PublicKey, token string, nodeKey *seal.PublicKey) *rawControl {
	t.Helper()
	raw := sendAgentHello(t, site, hubKey, agentHello{Token: token, NodeKey: encodeKey(nodeKey), hello: hello{Protocol: ProtocolVersion, Info: Info{Hostname: "raw", Features: []string{}}}})
	ctx := t.Context()
	var welcome hello
	if err := readSealed(ctx, raw.c, raw.sess, &welcome); err != nil {
		t.Fatal(err)
	}
	if welcome.Protocol != ProtocolVersion || welcome.Info.Hostname != "raw" {
		t.Fatalf("welcome = %+v", welcome)
	}
	// Device lists are larger than a handshake frame.
	raw.c.SetReadLimit(maxFrame)
	raw.devices = raw.readDevices(t)
	return raw
}

// readDevices reads the next hub message and fails unless it is a device
// list that comes within 5 seconds.
func (r *rawControl) readDevices(t *testing.T) []deviceEntry {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	var msg controlMessage
	if err := readSealed(ctx, r.c, r.sess, &msg); err != nil {
		t.Fatal(err)
	}
	if msg.Kind != kindDevices || msg.Ticket != "" || msg.Devices == nil {
		t.Fatalf("got %+v, want a device list", msg)
	}
	return *msg.Devices
}

// sendAgentHello runs a control handshake by hand up to the agent hello hi
// and reads nothing after it.
func sendAgentHello(t *testing.T, site *httptest.Server, hubKey *seal.PublicKey, hi agentHello) *rawControl {
	t.Helper()
	ctx := t.Context()
	c := dialControl(t, site, nil)
	ini, err := seal.NewControlInitiator(hubKey)
	if err != nil {
		t.Fatal(err)
	}
	defer ini.Close()
	helloFrame := ini.Hello()
	if err := c.Write(ctx, websocket.MessageBinary, helloFrame); err != nil {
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
	b, err := json.Marshal(hi)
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
	return &rawControl{c: c, sess: sess, sent: [][]byte{helloFrame, confirm, first}, reply: reply}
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
	stop()
	waitFor(t, func() bool { return !linked(hub, record.ID) })
	// Rotation ends the link within the monitor interval.
	connectAgent(t, hub, site, a, record.ID)
	if _, _, err := Edit(hub.Dir, "rotate", record.ID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return !linked(hub, record.ID) })
}

// currentLink returns the registered link of a machine, or nil.
func currentLink(hub *Hub, id string) *link {
	hub.mu.Lock()
	defer hub.mu.Unlock()
	return hub.links[id]
}

// A newer link that passed the token check replaces the old one. The old
// agent gets the reason, the old link's context and streams end, and the
// machine resolves to the new link at once. Nothing on the old link is
// replayed on the new one.
func TestControlLinkReplaced(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	record, token, err := Edit(hub.Dir, "add", "alpha")
	if err != nil {
		t.Fatal(err)
	}
	nodeKey := newNodeKey(t)
	first := controlHandshake(t, site, hub.key.PublicKey(), token, nodeKey)
	waitFor(t, func() bool { return linked(hub, record.ID) })
	old := currentLink(hub, record.ID)

	// A stream open on the old link.
	opened := make(chan *stream, 1)
	go func() {
		s, err := old.open(t.Context(), "node")
		if err != nil {
			t.Error(err)
		}
		opened <- s
	}()
	var inv invitation
	if err := readSealed(t.Context(), first.c, first.sess, &inv); err != nil {
		t.Fatal(err)
	}
	if _, status := dialStream(t, site, http.Header{ticketHeader: []string{inv.Ticket}}); status != http.StatusSwitchingProtocols {
		t.Fatalf("stream refused with %d", status)
	}
	s := <-opened

	controlHandshake(t, site, hub.key.PublicKey(), token, nodeKey)
	// The welcome goes out just before the link is registered.
	waitFor(t, func() bool {
		l := currentLink(hub, record.ID)
		return l != nil && l != old
	})
	l := currentLink(hub, record.ID)
	if old.ctx.Err() == nil {
		t.Fatal("old link context still live")
	}
	select {
	case <-s.done:
	case <-time.After(5 * time.Second):
		t.Fatal("old link stream still open")
	}
	_, _, err = first.c.Read(t.Context())
	if ce := closeReason(t, err); ce.Code != websocket.StatusPolicyViolation || ce.Reason != reasonReplaced {
		t.Fatalf("old link closed with %v", ce)
	}
	if _, err := old.open(t.Context(), "node"); err == nil {
		t.Fatal("old link opened a stream after it was replaced")
	}
	_, _, info, done, err := hub.Resolve(record.ID)
	if err != nil || info.Hostname != "raw" || done != l.ctx.Done() {
		t.Fatalf("resolve = %+v, %v", info, err)
	}
	// The old handler ended without taking the new link with it.
	<-time.After(2 * closeGrace)
	if currentLink(hub, record.ID) != l {
		t.Fatal("old link removed the new one")
	}
}

// A replaced link whose agent never answers, as after a half open drop,
// is dropped within closeGrace. The real agent links at once.
func TestControlLinkReplacesSilentLink(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	a, record := newAgent(t, hub, site.URL, "alpha")
	// This link never reads again, so it never answers the close.
	controlHandshake(t, site, hub.key.PublicKey(), a.Token, a.NodeKey)
	waitFor(t, func() bool { return linked(hub, record.ID) })
	old := currentLink(hub, record.ID)
	connectAgent(t, hub, site, a, record.ID)
	waitFor(t, func() bool { return currentLink(hub, record.ID) != old })
	if old.ctx.Err() == nil {
		t.Fatal("old link context still live")
	}
	infos, err := hub.List()
	if err != nil || len(infos) != 1 || !infos[0].Online || infos[0].Hostname != "alpha" {
		t.Fatalf("inventory = %+v, %v", infos, err)
	}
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
		{
			name:    "missing node key",
			change:  func(_ *testing.T, _ *Hub, a *Agent, _ Record) { a.NodeKey = nil },
			refused: "no node key",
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
	raw := controlHandshake(t, site, hub.key.PublicKey(), token, newNodeKey(t))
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

// A control socket that fails before its token check gives its handshake
// slot back before the close handshake, so a peer that never answers the
// close holds no slot. A socket that sends nothing holds its slot no
// longer than handshakeTimeout.
func TestControlFailureFreesSlot(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	t.Run("refused hello", func(t *testing.T) {
		c := dialControl(t, site, nil)
		start := time.Now()
		// The client never reads, so it never answers the close.
		if err := c.Write(t.Context(), websocket.MessageBinary, seal.AlertFrame(seal.ChannelControl, seal.AlertAuth)); err != nil {
			t.Fatal(err)
		}
		waitFor(t, func() bool { return hub.pending.Waiting() == 0 })
		// The library alone waits 5 s for the close reply.
		if d := time.Since(start); d > time.Second {
			t.Fatalf("slot came back after %v", d)
		}
	})
	t.Run("no first frame", func(t *testing.T) {
		c := dialControl(t, site, nil)
		start := time.Now()
		ctx, cancel := context.WithTimeout(t.Context(), 2*handshakeTimeout)
		defer cancel()
		if _, _, err := c.Read(ctx); err == nil || ctx.Err() != nil {
			t.Fatalf("idle socket read %v, want the hub to drop it", err)
		}
		waitFor(t, func() bool { return hub.pending.Waiting() == 0 })
		if d := time.Since(start); d > handshakeTimeout+time.Second {
			t.Fatalf("slot came back after %v", d)
		}
	})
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
	raw := controlHandshake(t, site, hub.key.PublicKey(), token, newNodeKey(t))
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

// updateFixture is an agent updater. Stage keeps the archive it got and
// where it was.
type updateFixture struct {
	applies atomic.Int32
	stages  atomic.Int32
	mu      sync.Mutex
	archive []byte
	path    string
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
	f.path = pkg.Archive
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

func (f *updateFixture) stagedFrom() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.path
}

// updateAgent readies a for update streams with fixture as its updater.
// Archives arrive in a temporary update directory. No signed release asset
// is small enough for a test, so the archive digest comes from the
// package, which signedPackage sets.
func updateAgent(t *testing.T, a *Agent, fixture *updateFixture) {
	t.Helper()
	info := fixture.Info(t.Context())
	a.Updater = fixture
	a.Info.Features = []string{update.Feature}
	a.Info.Update = &info
	a.stageDir = t.TempDir()
	a.digest = func(p update.Package) (string, error) {
		return strings.TrimPrefix(p.Asset.Digest, "sha256:"), nil
	}
}

// signedPackage is the published v0.0.6 release metadata with a test
// archive of the given bytes. Verify accepts it offline. Asset.Digest is
// the digest of the test archive.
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
	sum := sha256.Sum256(archive)
	return update.Package{
		Tag:       "v0.0.6",
		Asset:     update.Asset{Name: "tmuxde_0.0.6_linux_amd64.tar.gz", Size: int64(len(archive)), Digest: "sha256:" + hex.EncodeToString(sum[:])},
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
	// The archive arrived in the update directory and is gone after Stage.
	if dir := filepath.Dir(fixture.stagedFrom()); dir != a.stageDir {
		t.Fatalf("archive staged from %s, want %s", dir, a.stageDir)
	}
	expectEmptyDir(t, a.stageDir)
}

func expectEmptyDir(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("%s holds %d files, first %s", dir, len(entries), entries[0].Name())
	}
}

// The agent checks the archive against the signed checksum while it
// receives it. A mismatch never reaches the updater and leaves no file.
// One stage runs at a time. Neither failure ends the control link.
func TestUpdateArchiveChecked(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	a, record := newAgent(t, hub, site.URL, "updater")
	fixture := &updateFixture{}
	updateAgent(t, a, fixture)
	// The real check: the signed v0.0.6 checksum, which no test archive
	// matches.
	a.digest = nil
	connectAgent(t, hub, site, a, record.ID)
	target := hub.UpdateTargets()[0]
	pkg := signedPackage(t, testArchive("mismatch "))
	if err := target.Stage(t.Context(), "transaction", pkg); err == nil || !strings.Contains(err.Error(), "checksum mismatch") {
		t.Fatalf("stage = %v, want a checksum mismatch", err)
	}
	if fixture.stages.Load() != 0 {
		t.Fatal("archive with a wrong checksum reached the updater")
	}
	expectEmptyDir(t, a.stageDir)

	a.staging.Store(true)
	if err := target.Stage(t.Context(), "transaction", pkg); err == nil || !strings.Contains(err.Error(), "another update is staging") {
		t.Fatalf("stage while staging = %v", err)
	}
	a.staging.Store(false)
	expectEmptyDir(t, a.stageDir)
	if !target.Info(t.Context()).Online {
		t.Fatal("failed stage ended the control link")
	}
}

func TestSignedDigest(t *testing.T) {
	sum := strings.Repeat("ab", 32)
	for _, tt := range []struct {
		name      string
		checksums string
		want      string
	}{
		{"plain", "00  other.tar.gz\n" + sum + "  a.tar.gz\n", sum},
		{"binary mode", sum + " *a.tar.gz\n", sum},
		{"upper case", strings.ToUpper(sum) + "  a.tar.gz", sum},
		{"missing", sum + "  b.tar.gz\n", ""},
		{"twice", sum + "  a.tar.gz\n" + sum + "  a.tar.gz\n", ""},
		{"short", "abcd  a.tar.gz\n", ""},
		{"not hex", strings.Repeat("zz", 32) + "  a.tar.gz\n", ""},
	} {
		got, err := signedDigest(update.Package{Asset: update.Asset{Name: "a.tar.gz"}, Checksums: []byte(tt.checksums)})
		if got != tt.want || (err == nil) != (tt.want != "") {
			t.Errorf("%s: got %q, %v, want %q", tt.name, got, err, tt.want)
		}
	}
	pkg := signedPackage(t, []byte("x"))
	if got, err := signedDigest(pkg); err != nil || got != "5b465a9f92008b87014fe32fffc7b09d01ae07144512a5ce20ccb8fee3327bff" {
		t.Fatalf("v0.0.6 linux amd64 = %q, %v", got, err)
	}
}

// Archives arrive in the update directory next to the binary of an
// update.Host. It is made with mode 0700. Anything else there is refused.
func TestUpdateDir(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "tmuxde")
	a := &Agent{Updater: &update.Host{Binary: bin}}
	dir, err := a.updateDir()
	if err != nil || dir != filepath.Join(filepath.Dir(bin), ".tmuxde-update") {
		t.Fatalf("updateDir = %q, %v", dir, err)
	}
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() || info.Mode().Perm() != 0o700 {
		t.Fatalf("update directory = %v, %v", info, err)
	}
	if again, err := a.updateDir(); err != nil || again != dir {
		t.Fatalf("existing directory = %q, %v", again, err)
	}

	// Receive files left by an agent that stopped mid receive are removed.
	// Other files, and links that match the pattern, stay.
	stale := filepath.Join(dir, ".receive-123")
	keep := filepath.Join(dir, "staged.tar.gz")
	link0 := filepath.Join(dir, ".receive-link")
	for _, name := range []string{stale, keep} {
		if err := os.WriteFile(name, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(keep, link0); err != nil {
		t.Fatal(err)
	}
	if _, err := a.updateDir(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(stale); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale receive file kept: %v", err)
	}
	for _, name := range []string{keep, link0} {
		if _, err := os.Lstat(name); err != nil {
			t.Fatalf("%s removed: %v", name, err)
		}
	}

	link := &Agent{Updater: &update.Host{Binary: filepath.Join(t.TempDir(), "tmuxde")}}
	if err := os.Symlink(t.TempDir(), filepath.Join(filepath.Dir(link.Updater.(*update.Host).Binary), ".tmuxde-update")); err != nil {
		t.Fatal(err)
	}
	if _, err := link.updateDir(); err == nil {
		t.Fatal("symlink accepted as update directory")
	}
	if _, err := (&Agent{Updater: &updateFixture{}}).updateDir(); err == nil {
		t.Fatal("updater without a directory accepted")
	}
}
