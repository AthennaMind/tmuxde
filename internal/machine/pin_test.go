package machine

import (
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"tmuxde/internal/node"
	"tmuxde/internal/node/sealed"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/trust"
)

// recordFor reads the registry entry of id.
func recordFor(t *testing.T, hub *Hub, id string) Record {
	t.Helper()
	records, err := Records(hub.Dir)
	if err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(records, func(r Record) bool { return r.ID == id })
	if i < 0 {
		t.Fatalf("machine %s is not registered", id)
	}
	return records[i]
}

// sameCredential returns an agent with the credential of a and another
// node key, as a reinstalled machine or a stolen token would connect.
func sameCredential(t *testing.T, a *Agent) *Agent {
	t.Helper()
	return &Agent{URL: a.URL, Token: a.Token, HubKey: a.HubKey, NodeKey: newNodeKey(t), Info: a.Info}
}

// wantRefused checks that err is a lasting refusal whose cause holds
// cause and whose close reason is reason.
func wantRefused(t *testing.T, err error, cause, reason string) {
	t.Helper()
	var refused *refusedError
	if !errors.As(err, &refused) || !strings.Contains(refused.cause, cause) {
		t.Fatalf("got %v, want a refusal naming %q", err, cause)
	}
	if ce := closeReason(t, err); ce.Code != websocket.StatusPolicyViolation || ce.Reason != reason {
		t.Fatalf("closed with %v, want %q", ce, reason)
	}
}

// The hub pins the node key of the first agent of a machine. Another key
// is refused until forget-key or rotate clears the pin.
func TestNodeKeyPinned(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	a, record := newAgent(t, hub, site.URL, "alpha")
	if pin := recordFor(t, hub, record.ID).NodeKey; pin != "" {
		t.Fatalf("new machine has pin %q", pin)
	}
	stop := connectAgent(t, hub, site, a, record.ID)
	if pin := recordFor(t, hub, record.ID).NodeKey; pin != encodeKey(a.NodeKey) {
		t.Fatal("first connect did not pin the agent's node key")
	}
	stop()
	waitFor(t, func() bool { return !linked(hub, record.ID) })

	other := sameCredential(t, a)
	wantRefused(t, connectOnce(t, other, site), "forget-key", keyChangedReason(record.ID))
	if linked(hub, record.ID) {
		t.Fatal("agent with another node key was linked")
	}
	if pin := recordFor(t, hub, record.ID).NodeKey; pin != encodeKey(a.NodeKey) {
		t.Fatal("refused key changed the pin")
	}
	// The pinned agent still connects.
	stop = connectAgent(t, hub, site, a, record.ID)
	stop()
	waitFor(t, func() bool { return !linked(hub, record.ID) })

	// forget-key clears the pin only. The next agent pins its key.
	forgot, token, err := Edit(hub.Dir, "forget-key", record.ID)
	if err != nil || token != "" || forgot.NodeKey != "" || forgot.Hash != record.Hash {
		t.Fatalf("forget-key = %+v, %q, %v", forgot, token, err)
	}
	stop = connectAgent(t, hub, site, other, record.ID)
	if pin := recordFor(t, hub, record.ID).NodeKey; pin != encodeKey(other.NodeKey) {
		t.Fatal("connect after forget-key did not pin the new key")
	}
	stop()
	waitFor(t, func() bool { return !linked(hub, record.ID) })

	// rotate issues a new token and clears the pin as well.
	rotated, token, err := Edit(hub.Dir, "rotate", record.ID)
	if err != nil || token == "" || rotated.NodeKey != "" {
		t.Fatalf("rotate = %+v, %v", rotated, err)
	}
	a.Token = token
	connectAgent(t, hub, site, a, record.ID)
	if pin := recordFor(t, hub, record.ID).NodeKey; pin != encodeKey(a.NodeKey) {
		t.Fatal("connect after rotate did not pin the key")
	}
	if _, _, err := Edit(hub.Dir, "forget-key", "missing"); err == nil {
		t.Fatal("forget-key of an unknown machine succeeded")
	}
}

// No agent may pin the server's own node key or the pin of another
// enabled machine. A revoked machine's pin blocks nothing.
func TestNodeKeyInUse(t *testing.T) {
	hub := newTestHub(t)
	store, err := trust.New(hub.Dir)
	if err != nil {
		t.Fatal(err)
	}
	local := sealed.New(node.Disabled{}, store)
	localKey, err := local.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	hub.Local = local
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)

	a, alpha := newAgent(t, hub, site.URL, "alpha")
	connectAgent(t, hub, site, a, alpha.ID)
	b, beta := newAgent(t, hub, site.URL, "beta")
	b.NodeKey = a.NodeKey
	wantRefused(t, connectOnce(t, b, site), "same key", reasonKeyInUse)
	c, gamma := newAgent(t, hub, site.URL, "gamma")
	c.NodeKey = localKey
	wantRefused(t, connectOnce(t, c, site), "same key", reasonKeyInUse)
	for _, id := range []string{beta.ID, gamma.ID} {
		if linked(hub, id) || recordFor(t, hub, id).NodeKey != "" {
			t.Fatalf("refused machine %s was linked or pinned", id)
		}
	}

	if _, _, err := Edit(hub.Dir, "revoke", alpha.ID); err != nil {
		t.Fatal(err)
	}
	connectAgent(t, hub, site, b, beta.ID)
	if pin := recordFor(t, hub, beta.ID).NodeKey; pin != encodeKey(a.NodeKey) {
		t.Fatal("key of a revoked machine was not pinned")
	}
}

// A hello without a node key that parses is refused before any pin.
func TestNodeKeyInvalid(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	record, token, err := Edit(hub.Dir, "add", "alpha")
	if err != nil {
		t.Fatal(err)
	}
	key := newNodeKey(t).Bytes()
	for name, text := range map[string]string{
		"missing":       "",
		"not base64":    "not a key",
		"short":         base64.StdEncoding.EncodeToString(key[:len(key)-1]),
		"url alphabet":  base64.URLEncoding.EncodeToString(key),
		"unpadded":      base64.RawStdEncoding.EncodeToString(key),
		"trailing data": base64.StdEncoding.EncodeToString(append(key, 0)),
	} {
		raw := sendAgentHello(t, site, hub.key.PublicKey(), agentHello{Token: token, NodeKey: text, hello: hello{Protocol: ProtocolVersion, Info: Info{Features: []string{}}}})
		_, _, err := raw.c.Read(t.Context())
		if ce := closeReason(t, err); ce.Code != websocket.StatusPolicyViolation || ce.Reason != reasonHello {
			t.Fatalf("%s: closed with %v", name, ce)
		}
	}
	if linked(hub, record.ID) || recordFor(t, hub, record.ID).NodeKey != "" {
		t.Fatal("invalid node key was linked or pinned")
	}
}

// NodeKeys lists the pins of enabled machines by machine ID. It leaves out
// unpinned and revoked machines and entries edited by hand into something
// the wire refuses.
func TestNodeKeys(t *testing.T) {
	hub := newTestHub(t)
	if keys, err := hub.NodeKeys(); err != nil || keys == nil || len(keys) != 0 {
		t.Fatalf("empty registry: %+v, %v", keys, err)
	}
	pins := map[string]string{}
	var records []Record
	for _, name := range []string{"delta", "alpha", "gamma", "beta"} {
		record, _, err := Edit(hub.Dir, "add", name)
		if err != nil {
			t.Fatal(err)
		}
		records = append(records, record)
		if name == "beta" {
			continue
		}
		pins[name] = encodeKey(newNodeKey(t))
		if err := pinNodeKey(hub.Dir, record, pins[name], ""); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := Edit(hub.Dir, "revoke", records[2].ID); err != nil {
		t.Fatal(err)
	}
	err := editRecords(hub.Dir, func(list []Record) ([]Record, bool, error) {
		return append(list,
			Record{ID: "local", Name: "server", NodeKey: encodeKey(newNodeKey(t))},
			Record{ID: "bad-key", Name: "bad", NodeKey: "AAAA"},
			Record{ID: "no-name", NodeKey: encodeKey(newNodeKey(t))},
		), true, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	keys, err := hub.NodeKeys()
	if err != nil {
		t.Fatal(err)
	}
	want := []protocol.NodeKeyInfo{
		{MachineID: records[0].ID, Name: "delta", PublicKey: pins["delta"]},
		{MachineID: records[1].ID, Name: "alpha", PublicKey: pins["alpha"]},
	}
	slices.SortFunc(want, func(a, b protocol.NodeKeyInfo) int { return strings.Compare(a.MachineID, b.MachineID) })
	if !slices.Equal(keys, want) {
		t.Fatalf("keys %+v, want %+v", keys, want)
	}
	if err := (&server.NodeKeyListed{Type: "node-key:listed", Keys: keys}).Validate(); err != nil {
		t.Fatal(err)
	}

	// A machine ID listed twice drops both entries.
	err = editRecords(hub.Dir, func(list []Record) ([]Record, bool, error) {
		return append(list, Record{ID: records[0].ID, Name: "copy", NodeKey: encodeKey(newNodeKey(t))}), true, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if keys, err := hub.NodeKeys(); err != nil || len(keys) != 1 || keys[0].MachineID != records[1].ID {
		t.Fatalf("after a repeated ID: %+v, %v", keys, err)
	}
}

// A server without a local machine keeps its endpoint out of the machine
// list. Browsers still reach it by its ID.
func TestHiddenLocal(t *testing.T) {
	hub := newTestHub(t)
	store, err := trust.New(hub.Dir)
	if err != nil {
		t.Fatal(err)
	}
	local := sealed.New(node.Disabled{}, store)
	hub.Local = local
	hub.LocalInfo = Info{ID: "local", Name: "server", Online: true, Features: []string{}}
	if _, _, err := Edit(hub.Dir, "add", "alpha"); err != nil {
		t.Fatal(err)
	}
	infos, err := hub.List()
	if err != nil || len(infos) != 2 || !slices.ContainsFunc(infos, func(i Info) bool { return i.ID == "local" }) {
		t.Fatalf("list with a local machine = %+v, %v", infos, err)
	}
	hub.HideLocal = true
	infos, err = hub.List()
	if err != nil || len(infos) != 1 || infos[0].Name != "alpha" {
		t.Fatalf("list with a hidden local machine = %+v, %v", infos, err)
	}
	for _, id := range []string{"local", ""} {
		n, files, info, done, err := hub.Resolve(id)
		if err != nil || n != node.Sealed(local) || files == nil || info.ID != "local" || done != nil {
			t.Fatalf("resolve %q = %v, %+v, %v", id, n, info, err)
		}
	}
}

// forget-key on a live link ends it within the monitor interval. Browsers
// that sync with the server would hold no key for it until then. The close
// is not a refusal: the agent reconnects and pins its key again. When
// another agent with the same credential pinned its key and never linked,
// the live link ends the same way, and its agent is then refused.
func TestNodeKeyForgottenOnLiveLink(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	a, record := newAgent(t, hub, site.URL, "alpha")
	run := func() <-chan error {
		t.Helper()
		ended := make(chan error, 1)
		go func() { ended <- connectOnce(t, a, site) }()
		waitFor(t, func() bool { return linked(hub, record.ID) })
		return ended
	}
	wantEnded := func(ended <-chan error) {
		t.Helper()
		select {
		case err := <-ended:
			var refused *refusedError
			if errors.As(err, &refused) {
				t.Fatalf("link end is a refusal: %v", err)
			}
			if ce := closeReason(t, err); ce.Code != websocket.StatusTryAgainLater || ce.Reason != reasonPinChanged {
				t.Fatalf("closed with %v, want %q", ce, reasonPinChanged)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("link kept after its pin changed")
		}
		waitFor(t, func() bool { return !linked(hub, record.ID) })
	}

	ended := run()
	if _, _, err := Edit(hub.Dir, "forget-key", record.ID); err != nil {
		t.Fatal(err)
	}
	wantEnded(ended)
	ended = run()
	if pin := recordFor(t, hub, record.ID).NodeKey; pin != encodeKey(a.NodeKey) {
		t.Fatal("reconnect after forget-key did not pin the key again")
	}

	// Another agent pinned its key after a forget-key, then failed before
	// it linked.
	if _, _, err := Edit(hub.Dir, "forget-key", record.ID); err != nil {
		t.Fatal(err)
	}
	other := sameCredential(t, a)
	if err := pinNodeKey(hub.Dir, record, encodeKey(other.NodeKey), ""); err != nil {
		t.Fatal(err)
	}
	wantEnded(ended)
	wantRefused(t, connectOnce(t, a, site), "forget-key", keyChangedReason(record.ID))
	if pin := recordFor(t, hub, record.ID).NodeKey; pin != encodeKey(other.NodeKey) {
		t.Fatal("refused agent changed the pin")
	}
}

// NodeKeys holds at most protocol.NodeKeysMax keys and logs how many
// machines it left out. Only a registry edited by hand gets there, since
// Edit refuses more enabled machines.
func TestNodeKeysTooMany(t *testing.T) {
	hub := newTestHub(t)
	logs := &logBuffer{}
	hub.Logger = slog.New(slog.NewTextHandler(logs, nil))
	key := encodeKey(newNodeKey(t))
	err := editRecords(hub.Dir, func(list []Record) ([]Record, bool, error) {
		for i := range protocol.NodeKeysMax + 3 {
			list = append(list, Record{ID: fmt.Sprintf("m%04d", i), Name: "machine", Hash: tokenHash(secret()), NodeKey: key})
		}
		return list, true, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	keys, err := hub.NodeKeys()
	if err != nil || len(keys) != protocol.NodeKeysMax || keys[0].MachineID != "m0000" {
		t.Fatalf("NodeKeys = %d keys, %v", len(keys), err)
	}
	if !strings.Contains(logs.String(), "leftOut=3") {
		t.Fatalf("log does not count the machines left out:\n%s", logs.String())
	}
}

// Edit refuses more enabled machines than node-key:listed carries: add,
// and rotate of a revoked machine. Revoking one frees a place. Other
// edits work at the limit.
func TestMachineLimit(t *testing.T) {
	dir := t.TempDir()
	err := editRecords(dir, func(list []Record) ([]Record, bool, error) {
		for i := range maxMachines - 1 {
			list = append(list, Record{ID: fmt.Sprintf("m%04d", i), Name: "machine", Hash: tokenHash(secret())})
		}
		return list, true, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	last, _, err := Edit(dir, "add", "last")
	if err != nil {
		t.Fatalf("add up to the limit: %v", err)
	}
	if _, _, err := Edit(dir, "add", "one more"); !errors.Is(err, errTooManyMachines) {
		t.Fatalf("add past the limit: %v", err)
	}
	if _, _, err := Edit(dir, "revoke", last.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Edit(dir, "add", "again"); err != nil {
		t.Fatalf("add after a revoke: %v", err)
	}
	if _, _, err := Edit(dir, "rotate", last.ID); !errors.Is(err, errTooManyMachines) {
		t.Fatalf("rotate of a revoked machine past the limit: %v", err)
	}
	for _, op := range []string{"rotate", "forget-key", "revoke"} {
		if _, _, err := Edit(dir, op, "m0000"); err != nil {
			t.Fatalf("%s at the limit: %v", op, err)
		}
	}
	records, err := Records(dir)
	if err != nil || enabled(records) != maxMachines-1 || len(records) != maxMachines+1 {
		t.Fatalf("%d records, %d enabled, %v", len(records), enabled(records), err)
	}
}
