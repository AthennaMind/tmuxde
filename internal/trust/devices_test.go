package trust

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"tmuxde/internal/seal"
)

func TestDeviceLifecycle(t *testing.T) {
	s, c := newStore(t)
	pk := publicKey(t)
	d, err := s.AddDevice(pk, "  Work laptop  ", "code ABCD by cli")
	if err != nil {
		t.Fatal(err)
	}
	if d.ID != pk.DeviceID() || len(d.ID) != 32 {
		t.Fatalf("ID = %q, want %q", d.ID, pk.DeviceID())
	}
	if d.Name != "Work laptop" || d.AddedBy != "code ABCD by cli" || !d.Added.Equal(c.now()) {
		t.Fatalf("device = %+v", d)
	}

	cli := reopen(t, s)
	got, err := cli.Device(d.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got.PublicKey, pk.Bytes()) || got.Name != d.Name {
		t.Fatalf("Device = %+v", got)
	}
	if key, err := got.Key(); err != nil || !key.Equal(pk) {
		t.Fatalf("Key = %v, %v", key, err)
	}
	if key, err := (Device{PublicKey: pk.Bytes()}).Key(); err != nil || !key.Equal(pk) {
		t.Fatalf("Key of an unparsed device = %v, %v", key, err)
	}

	renamed, err := cli.RenameDevice(d.ID, "Old laptop")
	if err != nil || renamed.Name != "Old laptop" {
		t.Fatalf("RenameDevice = %+v, %v", renamed, err)
	}
	// The node store sees the CLI change on its next lookup.
	if got, err := s.Device(d.ID); err != nil || got.Name != "Old laptop" {
		t.Fatalf("Device after rename = %+v, %v", got, err)
	}

	other, err := s.AddDevice(publicKey(t), "Phone", "test")
	if err != nil {
		t.Fatal(err)
	}
	list, err := s.Devices()
	if err != nil {
		t.Fatal(err)
	}
	if ids := deviceIDList(list); !slices.Equal(ids, []string{d.ID, other.ID}) {
		t.Fatalf("Devices = %v", ids)
	}
	if n, err := cli.DeviceCount(); err != nil || n != 2 {
		t.Fatalf("DeviceCount = %d, %v", n, err)
	}

	revoked, err := cli.RevokeDevice(d.ID)
	if err != nil || revoked.ID != d.ID {
		t.Fatalf("RevokeDevice = %+v, %v", revoked, err)
	}
	if _, err := s.Device(d.ID); err != ErrUnknownDevice {
		t.Fatalf("Device after revoke: error = %v", err)
	}
	if _, err := cli.RevokeDevice(d.ID); err != ErrUnknownDevice {
		t.Fatalf("second revoke: error = %v", err)
	}
	if _, err := cli.RenameDevice(d.ID, "x"); err != ErrUnknownDevice {
		t.Fatalf("rename after revoke: error = %v", err)
	}
	list, err = s.Devices()
	if err != nil || !slices.Equal(deviceIDList(list), []string{other.ID}) {
		t.Fatalf("Devices after revoke = %v, %v", deviceIDList(list), err)
	}
}

// Pairing a device again keeps its place and refreshes the rest.
func TestAddDeviceAgain(t *testing.T) {
	s, c := newStore(t)
	pk := publicKey(t)
	first, err := s.AddDevice(pk, "Laptop", "one")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.AddDevice(publicKey(t), "Phone", "one"); err != nil {
		t.Fatal(err)
	}
	c.advance(time.Hour)
	again, err := s.AddDevice(pk, "Laptop 2", "two")
	if err != nil {
		t.Fatal(err)
	}
	list, err := s.Devices()
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].ID != first.ID || list[0].Name != "Laptop 2" || list[0].AddedBy != "two" || !list[0].Added.Equal(again.Added) {
		t.Fatalf("Devices = %+v", list)
	}
}

func TestAddDeviceRefusesBadInput(t *testing.T) {
	s, _ := newStore(t)
	pk := publicKey(t)
	tests := []struct {
		name    string
		pk      *seal.PublicKey
		devName string
		by      string
	}{
		{"no key", nil, "x", ""},
		{"empty name", pk, "   ", ""},
		{"long name", pk, strings.Repeat("é", maxNameLen+1), ""},
		{"control character", pk, "a\nb", ""},
		{"arabic letter mark", pk, "a\u061cb", ""},
		{"left to right mark", pk, "a\u200eb", ""},
		{"right to left mark", pk, "a\u200fb", ""},
		{"left to right embedding", pk, "a\u202ab", ""},
		{"right to left override", pk, "Laptop\u202egnp.exe", ""},
		{"left to right isolate", pk, "a\u2066b", ""},
		{"pop directional isolate", pk, "a\u2069b", ""},
		{"invalid UTF-8", pk, "a\xffb", ""},
		{"long added by", pk, "x", strings.Repeat("a", maxByLen+1)},
		{"control character in added by", pk, "x", "a\tb"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := s.AddDevice(tt.pk, tt.devName, tt.by); err == nil {
				t.Error("AddDevice accepted it")
			}
		})
	}
	if _, err := s.AddDevice(pk, strings.Repeat("é", maxNameLen), ""); err != nil {
		t.Errorf("64 character name refused: %v", err)
	}
	// Right to left text itself is fine. Only the invisible controls are
	// refused. U+202F and U+206A sit just past the refused ranges.
	for _, name := range []string{"מחשב נייד", "حاسوب", "a\u202fb", "a\u206ab", "a\u200db"} {
		if _, err := CleanDeviceName(name); err != nil {
			t.Errorf("CleanDeviceName(%q) refused: %v", name, err)
		}
	}
	if _, err := os.Stat(filepath.Join(s.Dir(), DevicesFile)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RenameDevice(pk.DeviceID(), ""); err == nil {
		t.Error("RenameDevice accepted an empty name")
	}
}

func TestMaxDevices(t *testing.T) {
	s, _ := newStore(t)
	file := devicesFile{}
	pk := publicKey(t).Bytes()
	keys := make([]*seal.PublicKey, MaxDevices)
	for i := range MaxDevices {
		// Distinct valid keys without paying for key generation each.
		// Any 32 bytes are an X25519 public key.
		k := bytes.Clone(pk)
		k[len(k)-1] ^= byte(i)
		k[len(k)-2] ^= byte(i >> 8)
		key, err := seal.ParsePublicKey(k)
		if err != nil {
			t.Fatal(err)
		}
		keys[i] = key
		file.Devices = append(file.Devices, Device{ID: key.DeviceID(), Name: fmt.Sprint(i), PublicKey: k})
	}
	writeDevices(t, s, file)
	if _, err := s.AddDevice(publicKey(t), "one more", ""); err == nil {
		t.Fatal("AddDevice went past MaxDevices")
	}
	// An existing device can still pair again.
	if _, err := s.AddDevice(keys[3], "again", ""); err != nil {
		t.Fatal(err)
	}
}

// Several CLI processes and a node change devices.json at once. The lock
// keeps every change.
func TestDevicesConcurrentEdits(t *testing.T) {
	s, _ := newStore(t)
	const n = 12
	keys := make([]*seal.PublicKey, n)
	for i := range keys {
		keys[i] = publicKey(t)
	}
	var wg sync.WaitGroup
	errs := make(chan error, n)
	for i := range n {
		wg.Go(func() {
			if _, err := reopen(t, s).AddDevice(keys[i], fmt.Sprintf("device %d", i), "test"); err != nil {
				errs <- err
			}
		})
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	list, err := s.Devices()
	if err != nil || len(list) != n {
		t.Fatalf("Devices = %d, %v, want %d", len(list), err, n)
	}

	for i := range n / 2 {
		wg.Go(func() {
			if _, err := reopen(t, s).RevokeDevice(keys[i].DeviceID()); err != nil {
				t.Error(err)
			}
		})
		wg.Go(func() {
			if _, err := reopen(t, s).RenameDevice(keys[n-1-i].DeviceID(), "renamed"); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	list, err = s.Devices()
	if err != nil || len(list) != n-n/2 {
		t.Fatalf("Devices after revokes = %d, %v", len(list), err)
	}
	for _, d := range list {
		if d.Name != "renamed" {
			t.Errorf("device %s kept name %q", d.ID, d.Name)
		}
	}
}

// A damaged devices.json trusts nobody. Edits refuse to write over it.
func TestDamagedDevicesFile(t *testing.T) {
	key := publicKey(t)
	pk, id := key.Bytes(), key.DeviceID()
	badMLKEM := bytes.Clone(pk)
	// Coefficients of 0xfff are above the ML-KEM modulus.
	badMLKEM[0], badMLKEM[1] = 0xff, 0xff
	tests := []struct {
		name string
		file string
	}{
		{"not json", "{"},
		{"wrong ID", mustJSON(t, devicesFile{Devices: []Device{{ID: "00", Name: "x", PublicKey: pk}}})},
		{"short key", mustJSON(t, devicesFile{Devices: []Device{{ID: id, Name: "x", PublicKey: pk[:10]}}})},
		{"bad ML-KEM half", mustJSON(t, devicesFile{Devices: []Device{{ID: id, Name: "x", PublicKey: badMLKEM}}})},
		{"twice", mustJSON(t, devicesFile{Devices: []Device{
			{ID: id, Name: "x", PublicKey: pk},
			{ID: id, Name: "y", PublicKey: pk},
		}})},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, _ := newStore(t)
			if err := os.MkdirAll(s.Dir(), 0o700); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(s.Dir(), DevicesFile)
			if err := os.WriteFile(path, []byte(tt.file), 0o600); err != nil {
				t.Fatal(err)
			}
			if _, err := s.Device(id); err == nil || errors.Is(err, ErrUnknownDevice) {
				t.Errorf("Device error = %v, want a read error", err)
			}
			if _, err := s.Devices(); err == nil {
				t.Error("Devices accepted it")
			}
			if _, err := s.AddDevice(publicKey(t), "x", ""); err == nil {
				t.Error("AddDevice wrote over it")
			}
			if got, _ := os.ReadFile(path); string(got) != tt.file {
				t.Error("file changed")
			}
		})
	}
}

// The lookup cache follows every write, also writes by other processes.
func TestDeviceCacheFollowsWrites(t *testing.T) {
	s, _ := newStore(t)
	cli := reopen(t, s)
	pk := publicKey(t)
	id := pk.DeviceID()
	if _, err := s.Device(id); err != ErrUnknownDevice {
		t.Fatalf("error = %v", err)
	}
	for i := range 20 {
		name := fmt.Sprintf("name %d", i)
		if _, err := cli.AddDevice(pk, name, ""); err != nil {
			t.Fatal(err)
		}
		got, err := s.Device(id)
		if err != nil || got.Name != name {
			t.Fatalf("round %d: Device = %q, %v", i, got.Name, err)
		}
	}
	if err := os.Remove(filepath.Join(s.Dir(), DevicesFile)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Device(id); err != ErrUnknownDevice {
		t.Fatalf("after removal: error = %v", err)
	}
}

// Callers cannot change the cached list through returned values.
func TestDevicesReturnsCopies(t *testing.T) {
	s, _ := newStore(t)
	pk := publicKey(t)
	if _, err := s.AddDevice(pk, "x", ""); err != nil {
		t.Fatal(err)
	}
	list, _ := s.Devices()
	list[0].Name = "changed"
	list[0].PublicKey[0] ^= 1
	d, _ := s.Device(pk.DeviceID())
	d.PublicKey[1] ^= 1
	again, err := s.Device(pk.DeviceID())
	if err != nil || again.Name != "x" || !bytes.Equal(again.PublicKey, pk.Bytes()) {
		t.Errorf("cache changed: %+v, %v", again, err)
	}
}

func TestWatchDevicesReportsRevoked(t *testing.T) {
	s, _ := newStore(t)
	a, err := s.AddDevice(publicKey(t), "a", "")
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.AddDevice(publicKey(t), "b", "")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	got := make(chan []string, 8)
	done := make(chan struct{})
	go func() {
		defer close(done)
		reopen(t, s).WatchDevices(ctx, 10*time.Millisecond, func(ids []string) { got <- ids })
	}()
	waitTick := func() { time.Sleep(200 * time.Millisecond) }
	waitTick()

	// A device added after the start is watched too.
	cDev, err := s.AddDevice(publicKey(t), "c", "")
	if err != nil {
		t.Fatal(err)
	}
	waitTick()
	if _, err := s.RenameDevice(a.ID, "renamed"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RevokeDevice(cDev.ID); err != nil {
		t.Fatal(err)
	}
	if ids := receive(t, got); !slices.Equal(ids, []string{cDev.ID}) {
		t.Fatalf("revoked = %v, want %v", ids, cDev.ID)
	}

	// A damaged file fails closed: every device counts as revoked.
	if err := os.WriteFile(filepath.Join(s.Dir(), DevicesFile), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	want := []string{a.ID, b.ID}
	slices.Sort(want)
	if ids := receive(t, got); !slices.Equal(ids, want) {
		t.Fatalf("revoked = %v, want %v", ids, want)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("WatchDevices did not return after cancel")
	}
	select {
	case ids := <-got:
		t.Fatalf("extra report %v", ids)
	default:
	}
}

func receive(t *testing.T, ch <-chan []string) []string {
	t.Helper()
	select {
	case ids := <-ch:
		return ids
	case <-time.After(5 * time.Second):
		t.Fatal("no revocation reported")
		return nil
	}
}

func deviceIDList(list []Device) []string {
	ids := make([]string, len(list))
	for i, d := range list {
		ids[i] = d.ID
	}
	return ids
}

func writeDevices(t *testing.T, s *Store, file devicesFile) {
	t.Helper()
	if err := os.MkdirAll(s.Dir(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(s.Dir(), DevicesFile), []byte(mustJSON(t, file)), 0o600); err != nil {
		t.Fatal(err)
	}
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
