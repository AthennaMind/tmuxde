package trust

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"tmuxde/internal/seal"
)

// HasHubKey sees a hub key once one exists and never makes one. A node key
// alone, as an agent has, is not a hub key.
func TestHasHubKey(t *testing.T) {
	s, _ := newStore(t)
	if _, err := s.NodeKey(); err != nil {
		t.Fatal(err)
	}
	if ok, err := s.HasHubKey(); err != nil || ok {
		t.Fatalf("HasHubKey with a node key only = %v, %v", ok, err)
	}
	if _, err := os.Stat(filepath.Join(s.Dir(), HubKeyFile)); !os.IsNotExist(err) {
		t.Fatalf("HasHubKey made a hub key: %v", err)
	}
	if _, err := s.HubKey(); err != nil {
		t.Fatal(err)
	}
	if ok, err := s.HasHubKey(); err != nil || !ok {
		t.Fatalf("HasHubKey after HubKey = %v, %v", ok, err)
	}
}

func TestDeviceSet(t *testing.T) {
	var set DeviceSet
	if n, err := set.DeviceCount(); err != nil || n != 0 {
		t.Fatalf("zero value holds %d devices, %v", n, err)
	}
	a, b := publicKey(t), publicKey(t)
	if err := set.Replace([]*seal.PublicKey{a, b}); err != nil {
		t.Fatal(err)
	}
	list, err := set.Devices()
	if err != nil || !slices.Equal(deviceIDList(list), []string{a.DeviceID(), b.DeviceID()}) {
		t.Fatalf("Devices = %v, %v", deviceIDList(list), err)
	}
	d, err := set.Device(b.DeviceID())
	if err != nil {
		t.Fatal(err)
	}
	if key, err := d.Key(); err != nil || !key.Equal(b) {
		t.Fatalf("device key %v, %v", key, err)
	}
	// Callers get copies.
	d.PublicKey[0] ^= 1
	list[0].PublicKey[0] ^= 1
	if again, _ := set.Device(b.DeviceID()); !again.key.Equal(b) || again.PublicKey[0] != b.Bytes()[0] {
		t.Fatal("Device returned the stored key bytes")
	}
	if again, _ := set.Device(a.DeviceID()); again.PublicKey[0] != a.Bytes()[0] {
		t.Fatal("Devices returned the stored key bytes")
	}

	// A bad list keeps the devices the set held.
	for name, keys := range map[string][]*seal.PublicKey{
		"twice":   {a, b, a},
		"missing": {a, nil},
		"too many": func() []*seal.PublicKey {
			keys := make([]*seal.PublicKey, MaxDevices+1)
			for i := range keys {
				keys[i] = publicKey(t)
			}
			return keys
		}(),
	} {
		if err := set.Replace(keys); err == nil {
			t.Errorf("%s: list accepted", name)
		}
		if n, _ := set.DeviceCount(); n != 2 {
			t.Fatalf("%s: set holds %d devices after a refused list", name, n)
		}
	}

	if err := set.Replace(nil); err != nil {
		t.Fatal(err)
	}
	if _, err := set.Device(a.DeviceID()); !errors.Is(err, ErrUnknownDevice) {
		t.Fatalf("emptied set: %v", err)
	}
	if n, _ := set.DeviceCount(); n != 0 {
		t.Fatalf("emptied set holds %d devices", n)
	}
}
