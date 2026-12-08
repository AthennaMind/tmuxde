package trust

import (
	"errors"
	"fmt"
	"slices"
	"sync"

	"tmuxde/internal/seal"
)

// DeviceSet holds paired devices in memory only. An agent keeps the
// devices paired with its server in one. The hub sends them over the
// control link, and nothing is written to disk. A sealed endpoint reads a
// DeviceSet as it reads a Store, but a DeviceSet cannot pair, rename or
// revoke. Its devices have an ID and a key, no name or time.
//
// The zero value holds no device. A DeviceSet is safe for concurrent use.
type DeviceSet struct {
	mu   sync.Mutex
	list []Device
}

// Replace makes keys the devices of the set. Each device gets the ID its
// key derives. It refuses more than MaxDevices keys and a key given twice,
// and then keeps the devices it held. No keys empty the set.
func (s *DeviceSet) Replace(keys []*seal.PublicKey) error {
	if len(keys) > MaxDevices {
		return fmt.Errorf("trust: at most %d devices can be paired", MaxDevices)
	}
	list := make([]Device, 0, len(keys))
	for _, key := range keys {
		if key == nil {
			return errors.New("trust: device key is missing")
		}
		id := key.DeviceID()
		if slices.ContainsFunc(list, func(d Device) bool { return d.ID == id }) {
			return fmt.Errorf("trust: device %q appears twice", id)
		}
		list = append(list, Device{ID: id, PublicKey: key.Bytes(), key: key})
	}
	s.mu.Lock()
	s.list = list
	s.mu.Unlock()
	return nil
}

// Devices returns the devices in the order Replace got them.
func (s *DeviceSet) Devices() ([]Device, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return cloneDevices(s.list), nil
}

// DeviceCount returns how many devices the set holds.
func (s *DeviceSet) DeviceCount() (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.list), nil
}

// Device returns the device with id. A device the set does not hold gives
// ErrUnknownDevice.
func (s *DeviceSet) Device(id string) (Device, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := slices.IndexFunc(s.list, func(d Device) bool { return d.ID == id })
	if i < 0 {
		return Device{}, ErrUnknownDevice
	}
	return cloneDevices(s.list[i : i+1])[0], nil
}
