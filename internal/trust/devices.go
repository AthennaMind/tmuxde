package trust

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"tmuxde/internal/seal"
)

// Device is one paired device. ID is derived from PublicKey, the wire
// form of device key D.
type Device struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	PublicKey []byte    `json:"publicKey"`
	Added     time.Time `json:"added"`
	AddedBy   string    `json:"addedBy"`

	// key is PublicKey parsed once on read.
	key *seal.PublicKey
}

// Key returns the parsed device key D for encapsulation.
func (d Device) Key() (*seal.PublicKey, error) {
	if d.key != nil {
		return d.key, nil
	}
	return seal.ParsePublicKey(d.PublicKey)
}

// devicesFile is the layout of devices.json.
type devicesFile struct {
	Devices []Device `json:"devices"`
}

const (
	// MaxDevices bounds devices.json.
	MaxDevices = 256
	// maxNameLen is the longest device name in characters.
	maxNameLen = 64
	// maxByLen bounds AddedBy and pairing creators in bytes.
	maxByLen = 256
	// PollInterval is how often WatchDevices reads devices.json. It
	// matches the machine record poll in internal/machine.
	PollInterval = 2 * time.Second
)

// ErrUnknownDevice means no paired device has the ID.
var ErrUnknownDevice = errors.New("trust: unknown device")

// devicesCache holds the last devices.json read with the file it came
// from. Every write renames a new file into place, so a changed file has a
// new identity, size or time.
type devicesCache struct {
	info fs.FileInfo
	list []Device
}

// Devices returns the paired devices in the order they were added. A
// missing devices.json means no devices.
func (s *Store) Devices() ([]Device, error) {
	list, err := s.cachedDevices()
	if err != nil {
		return nil, err
	}
	return cloneDevices(list), nil
}

// DeviceCount returns how many devices are paired. A node with none
// answers device hellos with the unpaired alert.
func (s *Store) DeviceCount() (int, error) {
	list, err := s.cachedDevices()
	return len(list), err
}

// Device returns the paired device with id. Handshakes call it for every
// device hello. It reads only file metadata while devices.json is
// unchanged. A device that is not paired gives ErrUnknownDevice.
func (s *Store) Device(id string) (Device, error) {
	list, err := s.cachedDevices()
	if err != nil {
		return Device{}, err
	}
	i := slices.IndexFunc(list, func(d Device) bool { return d.ID == id })
	if i < 0 {
		return Device{}, ErrUnknownDevice
	}
	d := list[i]
	d.PublicKey = bytes.Clone(d.PublicKey)
	return d, nil
}

// cachedDevices returns the current list. The result is shared and must
// not be changed.
func (s *Store) cachedDevices() ([]Device, error) {
	path := s.path(DevicesFile)
	// The checks run before the cache, so a file made writable later or
	// swapped for a link trusts no device either.
	f, info, err := openTrusted(path, 0o022)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	s.mu.Lock()
	c := s.devices
	s.mu.Unlock()
	if c.info != nil && os.SameFile(c.info, info) && c.info.Size() == info.Size() && c.info.ModTime().Equal(info.ModTime()) {
		return c.list, nil
	}
	b, err := readOpen(f, path)
	if err != nil {
		return nil, err
	}
	list, err := parseDevices(b)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.devices = devicesCache{info: info, list: list}
	s.mu.Unlock()
	return list, nil
}

// readDevices reads devices.json without the cache. The caller holds the
// lock.
func (s *Store) readDevices() ([]Device, error) {
	b, err := readFile(s.path(DevicesFile))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return parseDevices(b)
}

// parseDevices decodes devices.json. One bad entry fails the whole file,
// so a damaged file trusts no device.
func parseDevices(b []byte) ([]Device, error) {
	var file devicesFile
	if err := json.Unmarshal(b, &file); err != nil {
		return nil, fmt.Errorf("trust: %s: %w", DevicesFile, err)
	}
	seen := make(map[string]bool, len(file.Devices))
	for i, d := range file.Devices {
		key, err := seal.ParsePublicKey(d.PublicKey)
		if err != nil {
			return nil, fmt.Errorf("trust: %s: device %q: %w", DevicesFile, d.ID, err)
		}
		if d.ID != key.DeviceID() {
			return nil, fmt.Errorf("trust: %s: device %q does not match its public key", DevicesFile, d.ID)
		}
		if seen[d.ID] {
			return nil, fmt.Errorf("trust: %s: device %q appears twice", DevicesFile, d.ID)
		}
		seen[d.ID] = true
		file.Devices[i].key = key
	}
	return file.Devices, nil
}

// editDevices runs edit on a fresh read under the lock and writes the
// result.
func (s *Store) editDevices(edit func([]Device) ([]Device, error)) error {
	return s.locked(func() error {
		list, err := s.readDevices()
		if err != nil {
			return err
		}
		list, err = edit(list)
		if err != nil {
			return err
		}
		if list == nil {
			list = []Device{}
		}
		return s.writeJSON(DevicesFile, devicesFile{Devices: list})
	})
}

// AddDevice pairs the device with key D. A device that is paired already
// keeps its place and gets the new name, time and addedBy.
func (s *Store) AddDevice(key *seal.PublicKey, name, addedBy string) (Device, error) {
	if key == nil {
		return Device{}, errors.New("trust: device key is missing")
	}
	name, err := cleanName(name)
	if err != nil {
		return Device{}, err
	}
	if !validBy(addedBy) {
		return Device{}, fmt.Errorf("trust: added by must be at most %d bytes without control characters", maxByLen)
	}
	d := Device{
		ID:        key.DeviceID(),
		Name:      name,
		PublicKey: key.Bytes(),
		Added:     s.now().UTC().Truncate(time.Second),
		AddedBy:   addedBy,
		key:       key,
	}
	err = s.editDevices(func(list []Device) ([]Device, error) {
		if i := slices.IndexFunc(list, func(o Device) bool { return o.ID == d.ID }); i >= 0 {
			list[i] = d
			return list, nil
		}
		if len(list) >= MaxDevices {
			return nil, fmt.Errorf("trust: at most %d devices can be paired", MaxDevices)
		}
		return append(list, d), nil
	})
	if err != nil {
		return Device{}, err
	}
	return d, nil
}

// RenameDevice sets the name of a paired device.
func (s *Store) RenameDevice(id, name string) (Device, error) {
	name, err := cleanName(name)
	if err != nil {
		return Device{}, err
	}
	// An unknown ID creates nothing, not even the lock file.
	if _, err := s.Device(id); err != nil {
		return Device{}, err
	}
	var d Device
	err = s.editDevices(func(list []Device) ([]Device, error) {
		i := slices.IndexFunc(list, func(o Device) bool { return o.ID == id })
		if i < 0 {
			return nil, ErrUnknownDevice
		}
		list[i].Name = name
		d = list[i]
		return list, nil
	})
	return d, err
}

// RevokeDevice removes a paired device. A running node closes its sockets
// through WatchDevices.
func (s *Store) RevokeDevice(id string) (Device, error) {
	if _, err := s.Device(id); err != nil {
		return Device{}, err
	}
	var d Device
	err := s.editDevices(func(list []Device) ([]Device, error) {
		i := slices.IndexFunc(list, func(o Device) bool { return o.ID == id })
		if i < 0 {
			return nil, ErrUnknownDevice
		}
		d = list[i]
		return slices.Delete(list, i, i+1), nil
	})
	return d, err
}

// WatchDevices reads devices.json every interval until ctx ends. It calls
// revoked with the IDs that were paired at the last read and are gone now.
// A file that cannot be read counts as empty, so every device is reported.
// That fails closed, as handshakes refuse every device then too. An
// interval of zero or less means PollInterval. Run it in its own
// goroutine. revoked runs on that goroutine.
func (s *Store) WatchDevices(ctx context.Context, interval time.Duration, revoked func(ids []string)) {
	if interval <= 0 {
		interval = PollInterval
	}
	known := s.deviceIDs()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		current := s.deviceIDs()
		var gone []string
		for id := range known {
			if !current[id] {
				gone = append(gone, id)
			}
		}
		known = current
		if len(gone) > 0 {
			slices.Sort(gone)
			revoked(gone)
		}
	}
}

// deviceIDs returns the set of paired IDs, empty on any error.
func (s *Store) deviceIDs() map[string]bool {
	list, err := s.cachedDevices()
	if err != nil {
		return map[string]bool{}
	}
	ids := make(map[string]bool, len(list))
	for _, d := range list {
		ids[d.ID] = true
	}
	return ids
}

// CleanDeviceName trims a device name and checks it as AddDevice does. A
// pairing node calls it before it burns the code.
func CleanDeviceName(name string) (string, error) { return cleanName(name) }

// cleanName trims a device name and checks it: 1 to 64 characters of
// valid UTF-8 without control characters or bidi controls.
func cleanName(name string) (string, error) {
	name = strings.TrimSpace(name)
	n := utf8.RuneCountInString(name)
	if n == 0 || n > maxNameLen || !utf8.ValidString(name) || strings.ContainsFunc(name, badNameRune) {
		return "", fmt.Errorf("trust: device name must be 1 to %d characters without control characters", maxNameLen)
	}
	return name, nil
}

// badNameRune reports a control character or a Unicode bidi control. A
// bidi control can make one name read as another. The UI refuses the
// same list.
func badNameRune(r rune) bool {
	switch {
	case unicode.IsControl(r):
		return true
	case r == '\u061c', r == '\u200e', r == '\u200f':
		return true
	case r >= '\u202a' && r <= '\u202e', r >= '\u2066' && r <= '\u2069':
		return true
	}
	return false
}

// validBy checks an addedBy or creator value: valid UTF-8 of at most
// maxByLen bytes without control characters. CLI output prints it.
func validBy(s string) bool {
	return len(s) <= maxByLen && utf8.ValidString(s) && !strings.ContainsFunc(s, unicode.IsControl)
}

func cloneDevices(list []Device) []Device {
	out := make([]Device, len(list))
	for i, d := range list {
		d.PublicKey = bytes.Clone(d.PublicKey)
		out[i] = d
	}
	return out
}
