package sealed

import (
	"encoding/base64"
	"errors"
	"slices"
	"testing"
	"time"

	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// newAgentWorld returns a world whose endpoint runs as an agent's does:
// its devices come from set, as the hub sends them. The store holds only
// the node key.
func newAgentWorld(t *testing.T) (*world, *trust.DeviceSet) {
	t.Helper()
	store, err := trust.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	set := &trust.DeviceSet{}
	inner := newFakeNode()
	ep := New(inner, store, WithName("agent"), WithPollInterval(10*time.Millisecond), WithReadOnlyDevices(set))
	pk, err := ep.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	return &world{inner: inner, store: store, ep: ep, node: pk}, set
}

// An agent's endpoint trusts the devices in its set and nothing else.
// Removing a device from the set closes its connections.
func TestReadOnlyDevices(t *testing.T) {
	w, set := newAgentWorld(t)
	d, keep := mustKey(t), mustKey(t)

	// No list yet: every device hello gets the unpaired alert.
	ini, err := seal.NewDeviceInitiator(d, w.node)
	if err != nil {
		t.Fatal(err)
	}
	defer ini.Close()
	out := w.open(t, 1)
	if err := w.ep.HandleSealed(t.Context(), 1, ini.Hello()); err == nil {
		t.Fatal("hello accepted before any device list")
	}
	out.wantAlert(t, seal.AlertUnpaired)

	if err := set.Replace([]*seal.PublicKey{d.PublicKey(), keep.PublicKey()}); err != nil {
		t.Fatal(err)
	}
	b := w.connect(t, 2, d)
	other := w.connect(t, 3, keep)
	if err := b.send(t, &client.SessionList{Type: "session:list"}); err != nil {
		t.Fatal(err)
	}
	if got := <-w.inner.handled; got.WireType() != "session:list" {
		t.Fatalf("inner node got %s", got.WireType())
	}
	// The store pairs nothing: a device it holds is not trusted.
	stored := w.addDevice(t)
	ini, err = seal.NewDeviceInitiator(stored, w.node)
	if err != nil {
		t.Fatal(err)
	}
	defer ini.Close()
	out = w.open(t, 4)
	if err := w.ep.HandleSealed(t.Context(), 4, ini.Hello()); err == nil {
		t.Fatal("device from the store accepted")
	}
	out.wantAlert(t, seal.AlertUnknownDevice)

	if err := set.Replace([]*seal.PublicKey{keep.PublicKey()}); err != nil {
		t.Fatal(err)
	}
	b.out.waitClosed(t)
	time.Sleep(50 * time.Millisecond)
	if other.out.isClosed() {
		t.Fatal("removing one device closed another")
	}
	if err := set.Replace(nil); err != nil {
		t.Fatal(err)
	}
	other.out.waitClosed(t)
}

// An agent's endpoint refuses device management and node-key:list. None
// of them reaches the inner node or changes the store.
func TestReadOnlyRefusesDeviceMessages(t *testing.T) {
	w, set := newAgentWorld(t)
	d := mustKey(t)
	if err := set.Replace([]*seal.PublicKey{d.PublicKey()}); err != nil {
		t.Fatal(err)
	}
	b := w.connect(t, 1, d)
	for _, tc := range []struct {
		msg  client.Message
		text string
	}{
		{&client.DeviceList{Type: "device:list"}, textServerDevices},
		{&client.DeviceRename{Type: "device:rename", ID: d.PublicKey().DeviceID(), Name: "Phone"}, textServerDevices},
		{&client.DeviceRevoke{Type: "device:revoke", ID: d.PublicKey().DeviceID()}, textServerDevices},
		{&client.PairCreate{Type: "pair:create"}, textServerDevices},
		{&client.NodeKeyList{Type: "node-key:list"}, textNoNodeKeys},
	} {
		if err := b.send(t, tc.msg); err != nil {
			t.Fatal(err)
		}
		if e := b.wantError(t, CodeInvalidMessage); e.Message != tc.text {
			t.Errorf("%s: error %q, want %q", tc.msg.WireType(), e.Message, tc.text)
		}
	}
	if b.out.isClosed() {
		t.Fatal("a refused device message closed the socket")
	}
	w.noInner(t)
	if n, _ := set.DeviceCount(); n != 1 {
		t.Fatalf("set holds %d devices", n)
	}
	if n, _ := w.store.DeviceCount(); n != 0 {
		t.Fatalf("store holds %d devices", n)
	}
	if _, err := w.store.LookupPairing("ABCD"); !errors.Is(err, trust.ErrBadCode) {
		t.Fatalf("pairing code stored: %v", err)
	}
}

// An agent's endpoint never pairs. A pair hello gets the decoy reply and
// fails with bad-code, even for a code its own store still holds, and the
// failure is not counted on that code.
func TestReadOnlyRefusesPairing(t *testing.T) {
	w, _ := newAgentWorld(t)
	code, err := w.store.CreatePairing(trust.CLICreator)
	if err != nil {
		t.Fatal(err)
	}
	b, err := w.pair(t, 1, code.Text)
	if err == nil {
		t.Fatal("pairing accepted on a read only endpoint")
	}
	b.out.wantAlert(t, seal.AlertBadCode)
	w.ep.CloseSealed(1)
	p, err := w.store.LookupPairing(code.ID)
	if err != nil || p.Attempts != 0 {
		t.Fatalf("code after a refused pairing: %+v, %v", p, err)
	}
	if n, _ := w.store.DeviceCount(); n != 0 {
		t.Fatalf("store holds %d devices", n)
	}
	w.noInner(t)
}

// The server's endpoint answers node-key:list with what the hub pinned.
// A registry it cannot read gets an error that keeps the socket.
func TestNodeKeyList(t *testing.T) {
	store, err := trust.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	agent := mustKey(t).PublicKey()
	want := []protocol.NodeKeyInfo{{
		MachineID: "3f9a1c7e5b2d4086a1e3c5f7",
		Name:      "alpha",
		PublicKey: base64.StdEncoding.EncodeToString(agent.Bytes()),
	}}
	var listErr error
	var listed []protocol.NodeKeyInfo
	inner := newFakeNode()
	ep := New(inner, store, WithNodeKeys(func() ([]protocol.NodeKeyInfo, error) { return listed, listErr }))
	pk, err := ep.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	w := &world{inner: inner, store: store, ep: ep, node: pk}
	b := w.connect(t, 1, w.addDevice(t))

	list := func() *server.NodeKeyListed {
		t.Helper()
		if err := b.send(t, &client.NodeKeyList{Type: "node-key:list"}); err != nil {
			t.Fatal(err)
		}
		msg := b.receive(t)
		got, ok := msg.(*server.NodeKeyListed)
		if !ok {
			t.Fatalf("got %+v, want node-key:listed", msg)
		}
		return got
	}
	if got := list(); got.Keys == nil || len(got.Keys) != 0 {
		t.Fatalf("no pins: %+v", got.Keys)
	}
	listed = want
	if got := list(); !slices.Equal(got.Keys, want) {
		t.Fatalf("keys %+v, want %+v", got.Keys, want)
	}
	listErr = errors.New("machines.json unreadable")
	if err := b.send(t, &client.NodeKeyList{Type: "node-key:list"}); err != nil {
		t.Fatal(err)
	}
	if e := b.wantError(t, CodeHandlerError); e.Message != textNodeKeysFailed {
		t.Fatalf("error %q", e.Message)
	}
	if b.out.isClosed() {
		t.Fatal("a failed list closed the socket")
	}
	w.noInner(t)
}

// An endpoint without WithNodeKeys does not answer node-key:list.
func TestNodeKeyListNeedsOption(t *testing.T) {
	w := newWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	if err := b.send(t, &client.NodeKeyList{Type: "node-key:list"}); err != nil {
		t.Fatal(err)
	}
	if e := b.wantError(t, CodeInvalidMessage); e.Message != textNoNodeKeys {
		t.Fatalf("error %q", e.Message)
	}
	w.noInner(t)
}
