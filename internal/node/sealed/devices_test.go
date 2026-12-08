package sealed

import (
	"bytes"
	"errors"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"tmuxde/internal/node"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// devices sends device:list and returns the answer.
func (b *browser) devices(t *testing.T) *server.DeviceListed {
	t.Helper()
	if err := b.send(t, &client.DeviceList{Type: "device:list"}); err != nil {
		t.Fatal(err)
	}
	return b.wantDevices(t)
}

func (b *browser) wantDevices(t *testing.T) *server.DeviceListed {
	t.Helper()
	msg := b.receive(t)
	listed, ok := msg.(*server.DeviceListed)
	if !ok {
		t.Fatalf("got %+v, want device:listed", msg)
	}
	return listed
}

// noInner fails when a device message reached the inner node.
func (w *world) noInner(t *testing.T) {
	t.Helper()
	select {
	case msg := <-w.inner.handled:
		t.Fatalf("inner node got %s", msg.WireType())
	default:
	}
}

func TestDeviceList(t *testing.T) {
	w := newWorld(t)
	d := w.addDevice(t)
	other := w.addDevice(t)
	b := w.connect(t, 1, d)
	listed := b.devices(t)
	if len(listed.Devices) != 2 {
		t.Fatalf("devices %+v", listed.Devices)
	}
	for i, want := range []*seal.PrivateKey{d, other} {
		got := listed.Devices[i]
		stored, err := w.store.Device(want.PublicKey().DeviceID())
		if err != nil {
			t.Fatal(err)
		}
		if got.ID != stored.ID || got.Name != "Laptop" || got.AddedBy != "test" || got.Current != (i == 0) {
			t.Errorf("device %d = %+v", i, got)
		}
		added, err := time.Parse(time.RFC3339, got.Added)
		if err != nil || !added.Equal(stored.Added) {
			t.Errorf("device %d added %q, stored %v", i, got.Added, stored.Added)
		}
	}
	w.noInner(t)
}

func TestDeviceRename(t *testing.T) {
	w := newWorld(t)
	d := w.addDevice(t)
	other := w.addDevice(t).PublicKey().DeviceID()
	b := w.connect(t, 1, d)
	if err := b.send(t, &client.DeviceRename{Type: "device:rename", ID: other, Name: "  Phone  "}); err != nil {
		t.Fatal(err)
	}
	listed := b.wantDevices(t)
	if len(listed.Devices) != 2 || listed.Devices[1].Name != "Phone" {
		t.Fatalf("devices %+v", listed.Devices)
	}
	if stored, err := w.store.Device(other); err != nil || stored.Name != "Phone" {
		t.Fatalf("stored %+v, %v", stored, err)
	}

	if err := b.send(t, &client.DeviceRename{Type: "device:rename", ID: other, Name: "   "}); err != nil {
		t.Fatal(err)
	}
	b.wantError(t, CodeInvalidName)
	unknown := mustKey(t).PublicKey().DeviceID()
	if err := b.send(t, &client.DeviceRename{Type: "device:rename", ID: unknown, Name: "Ghost"}); err != nil {
		t.Fatal(err)
	}
	b.wantError(t, CodeDeviceNotFound)

	// A control character fails the schema before the trust store.
	frame, err := b.sess.Seal([]byte(`{"type":"device:rename","id":"` + other + `","name":"a\u0007b"}`))
	if err != nil {
		t.Fatal(err)
	}
	if err := w.ep.HandleSealed(t.Context(), 1, frame); err != nil {
		t.Fatal(err)
	}
	b.wantError(t, CodeInvalidMessage)
	if stored, _ := w.store.Device(other); stored.Name != "Phone" {
		t.Fatalf("name changed to %q", stored.Name)
	}
	if b.out.isClosed() {
		t.Fatal("a refused rename closed the socket")
	}
	w.noInner(t)
}

func TestDeviceRevoke(t *testing.T) {
	w := newWorld(t)
	// No sweep within the test, so only the revoke can close sockets.
	w.ep.interval = time.Hour
	d := w.addDevice(t)
	gone := w.addDevice(t)
	b := w.connect(t, 1, d)
	victim := w.connect(t, 2, gone)
	twice := w.connect(t, 3, gone)

	if err := b.send(t, &client.DeviceRevoke{Type: "device:revoke", ID: gone.PublicKey().DeviceID()}); err != nil {
		t.Fatal(err)
	}
	listed := b.wantDevices(t)
	if len(listed.Devices) != 1 || listed.Devices[0].ID != d.PublicKey().DeviceID() || !listed.Devices[0].Current {
		t.Fatalf("devices %+v", listed.Devices)
	}
	victim.out.waitClosed(t)
	twice.out.waitClosed(t)
	if b.out.isClosed() {
		t.Fatal("revoke closed the caller")
	}
	// The revoked socket takes nothing more.
	if err := victim.send(t, &client.SessionList{Type: "session:list"}); err == nil {
		t.Fatal("revoked connection took a message")
	}
	// Work the inner node already took is stopped at once, before the hub
	// closes the socket. The caller keeps running.
	w.inner.mu.Lock()
	stopped := slices.Clone(w.inner.stopped)
	w.inner.mu.Unlock()
	slices.Sort(stopped)
	if !slices.Equal(stopped, []node.ConnID{2, 3}) {
		t.Fatalf("stopped %v, want the two revoked connections", stopped)
	}
	if _, err := w.store.Device(gone.PublicKey().DeviceID()); !errors.Is(err, trust.ErrUnknownDevice) {
		t.Fatalf("device still stored: %v", err)
	}

	if err := b.send(t, &client.DeviceRevoke{Type: "device:revoke", ID: gone.PublicKey().DeviceID()}); err != nil {
		t.Fatal(err)
	}
	b.wantError(t, CodeDeviceNotFound)
	w.noInner(t)
}

// Forget this device revokes the caller. The answer comes first, then the
// socket closes and the device key no longer opens a session.
func TestDeviceRevokeSelf(t *testing.T) {
	w := newWorld(t)
	w.ep.interval = time.Hour
	d := w.addDevice(t)
	keep := w.addDevice(t)
	b := w.connect(t, 1, d)
	other := w.connect(t, 2, keep)
	if err := b.send(t, &client.DeviceRevoke{Type: "device:revoke", ID: d.PublicKey().DeviceID()}); err != nil {
		t.Fatal(err)
	}
	listed := b.wantDevices(t)
	if len(listed.Devices) != 1 || listed.Devices[0].ID != keep.PublicKey().DeviceID() || listed.Devices[0].Current {
		t.Fatalf("devices %+v", listed.Devices)
	}
	b.out.waitClosed(t)
	if err := b.send(t, &client.DeviceList{Type: "device:list"}); err == nil {
		t.Fatal("revoked caller took a message")
	}
	if other.out.isClosed() {
		t.Fatal("self revoke closed another device")
	}

	ini, err := seal.NewDeviceInitiator(d, w.node)
	if err != nil {
		t.Fatal(err)
	}
	defer ini.Close()
	out := w.open(t, 3)
	if err := w.ep.HandleSealed(t.Context(), 3, ini.Hello()); err == nil {
		t.Fatal("forgotten device hello accepted")
	}
	out.wantAlert(t, seal.AlertUnknownDevice)
}

// The last device may revoke itself. The machine is unpaired then.
func TestDeviceRevokeLast(t *testing.T) {
	w := newWorld(t)
	d := w.addDevice(t)
	b := w.connect(t, 1, d)
	if err := b.send(t, &client.DeviceRevoke{Type: "device:revoke", ID: d.PublicKey().DeviceID()}); err != nil {
		t.Fatal(err)
	}
	if listed := b.wantDevices(t); len(listed.Devices) != 0 {
		t.Fatalf("devices %+v", listed.Devices)
	}
	b.out.waitClosed(t)
	if n, err := w.store.DeviceCount(); err != nil || n != 0 {
		t.Fatalf("devices left %d, %v", n, err)
	}
}

func TestPairCreate(t *testing.T) {
	w := newWorld(t)
	d := w.addDevice(t)
	b := w.connect(t, 1, d)
	if err := b.send(t, &client.PairCreate{Type: "pair:create"}); err != nil {
		t.Fatal(err)
	}
	msg := b.receive(t)
	created, ok := msg.(*server.PairCreated)
	if !ok {
		t.Fatalf("got %+v, want pair:created", msg)
	}
	expires, err := time.Parse(time.RFC3339, created.Expires)
	if err != nil {
		t.Fatal(err)
	}
	if left := time.Until(expires); left <= trust.PairingTTL-time.Minute || left > trust.PairingTTL {
		t.Fatalf("code expires in %v", left)
	}
	code, err := seal.ParsePairCode(created.Code)
	if err != nil {
		t.Fatal(err)
	}
	stored, err := w.store.LookupPairing(code.ID())
	if err != nil {
		t.Fatal(err)
	}
	self := d.PublicKey().DeviceID()
	if stored.Creator != "device "+self || !bytes.Equal(stored.PSK, code.PSK()) {
		t.Fatalf("stored code %+v", stored)
	}

	// A new device pairs with it and names the device that made the code.
	added := w.pairDevice(t, 2, created.Code)
	got, err := w.store.Device(added.PublicKey().DeviceID())
	if err != nil {
		t.Fatal(err)
	}
	if want := "code " + code.ID() + " by device " + self; got.AddedBy != want {
		t.Fatalf("addedBy %q, want %q", got.AddedBy, want)
	}
	w.noInner(t)
}

// pairDevice pairs a new device with code text on connection id.
func (w *world) pairDevice(t *testing.T, id node.ConnID, text string) *seal.PrivateKey {
	t.Helper()
	p, err := w.pair(t, id, text)
	if err != nil {
		t.Fatal(err)
	}
	var pn pairNode
	p.receiveJSON(t, &pn)
	d := mustKey(t)
	if err := p.sendJSON(t, map[string]any{"type": "pair:device", "publicKey": d.PublicKey().Bytes(), "name": "New phone"}); err != nil {
		t.Fatal(err)
	}
	var done pairDone
	p.receiveJSON(t, &done)
	if done.DeviceID != d.PublicKey().DeviceID() {
		t.Fatalf("pair:done %+v", done)
	}
	p.out.waitClosed(t)
	return d
}

func TestDeviceLimits(t *testing.T) {
	w := newWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	// A device stops one code short. The last slot is for tmuxde pair.
	for range trust.MaxActiveCodes - 1 {
		if err := b.send(t, &client.PairCreate{Type: "pair:create"}); err != nil {
			t.Fatal(err)
		}
		if _, ok := b.receive(t).(*server.PairCreated); !ok {
			t.Fatal("no pair:created")
		}
	}
	if err := b.send(t, &client.PairCreate{Type: "pair:create"}); err != nil {
		t.Fatal(err)
	}
	b.wantError(t, CodeBusy)
	if _, err := w.store.CreatePairing(trust.CLICreator); err != nil {
		t.Fatalf("tmuxde pair after a device filled its slots: %v", err)
	}

	// A device ID of the wrong form fails the schema.
	frame, err := b.sess.Seal([]byte(`{"type":"device:revoke","id":"AB2C"}`))
	if err != nil {
		t.Fatal(err)
	}
	if err := w.ep.HandleSealed(t.Context(), 1, frame); err != nil {
		t.Fatal(err)
	}
	if e := b.wantError(t, CodeInvalidMessage); !strings.Contains(e.Message, "id: ") {
		t.Fatalf("error %q", e.Message)
	}
	if b.out.isClosed() {
		t.Fatal("a refused request closed the socket")
	}
	w.noInner(t)
}

func TestFitText(t *testing.T) {
	long := strings.Repeat("😀", 70)
	for _, tc := range []struct{ in, want string }{
		{"Laptop", "Laptop"},
		{"  ", "Device"},
		{"", "Device"},
		{long, strings.Repeat("😀", 64)},
	} {
		if got := fitText(tc.in, 128, "Device"); got != tc.want {
			t.Errorf("fitText(%q) = %q", tc.in, got)
		}
	}
}

// WithDevicesChanged reports each change the endpoint makes to its paired
// devices: a pairing, a rename and a revoke. A list and a failed change
// report nothing.
func TestDevicesChangedReported(t *testing.T) {
	w := newWorld(t)
	var reports atomic.Int32
	WithDevicesChanged(func() { reports.Add(1) })(w.ep)
	want := func(n int32) {
		t.Helper()
		if got := reports.Load(); got != n {
			t.Fatalf("%d reports, want %d", got, n)
		}
	}
	b := w.connect(t, 1, w.addDevice(t))
	b.devices(t)
	want(0)

	code, err := w.store.CreatePairing(trust.CLICreator)
	if err != nil {
		t.Fatal(err)
	}
	other := w.pairDevice(t, 2, code.Text).PublicKey().DeviceID()
	want(1)
	if err := b.send(t, &client.DeviceRename{Type: "device:rename", ID: other, Name: "Tablet"}); err != nil {
		t.Fatal(err)
	}
	b.wantDevices(t)
	want(2)
	if err := b.send(t, &client.DeviceRename{Type: "device:rename", ID: "00112233445566778899aabbccddeeff", Name: "Tablet"}); err != nil {
		t.Fatal(err)
	}
	b.wantError(t, CodeDeviceNotFound)
	want(2)
	if err := b.send(t, &client.DeviceRevoke{Type: "device:revoke", ID: other}); err != nil {
		t.Fatal(err)
	}
	b.wantDevices(t)
	want(3)
}
