package machine

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"tmuxde/internal/protocol"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// Server device trust. A browser pairs once, with the server. Every agent
// trusts the devices paired with the server: the hub reads the server's
// devices.json and sends the list to each agent over its sealed control
// link. The first list goes out right after the welcome, before the link
// is registered, so it precedes every invitation. A new list follows every
// change. The agent keeps the list in memory only.
//
// The browser learns the node key of each agent from the server, on
// channel N of the local endpoint, see NodeKeys. The hub pins that key on
// the agent's first connect, see pinNodeKey.

// deviceFailures is how many failed devices.json reads in a row send an
// empty list, so agents trust no device. One failed read sends nothing.
const deviceFailures = 2

// errHubClosed refuses a link that passed its handshake after Close.
var errHubClosed = errors.New("hub closed")

// deviceWatch holds the device list the hub sends its agents. version
// grows with every change, so a link knows whether it sent the latest.
type deviceWatch struct {
	store *trust.Store
	// done closes when the polls stop, after Hub.Close.
	done chan struct{}
	// kick asks for a read before the next poll, see DevicesChanged.
	kick chan struct{}

	mu      sync.Mutex
	version uint64
	// list is replaced on change, never changed in place.
	list   []deviceEntry
	failed int
}

// current returns the list and its version.
func (w *deviceWatch) current() (uint64, []deviceEntry) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.version, w.list
}

// poll reads devices.json once and reports whether the list changed. A
// read that fails deviceFailures times in a row makes the list empty. So
// does a list longer than agents take: trust.MaxDevices. The server's own
// endpoint still reads such a list, so its devices can be revoked from
// there or with tmuxde devices revoke until few enough are left.
func (w *deviceWatch) poll(h *Hub) bool {
	devices, err := w.store.Devices()
	if err == nil && len(devices) > trust.MaxDevices {
		err = fmt.Errorf("%s lists %d devices, agents take at most %d. Revoke devices until %d are left", trust.DevicesFile, len(devices), trust.MaxDevices, trust.MaxDevices)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if err != nil {
		w.failed++
		switch {
		case w.failed < deviceFailures:
			h.log().Warn("paired devices unusable for agents, reading again at next poll", "error", err)
			return false
		case w.failed == deviceFailures:
			h.log().Error("paired devices unusable for agents, agents trust no device", "error", err)
		}
		devices = nil
	} else {
		w.failed = 0
	}
	list := make([]deviceEntry, 0, len(devices))
	for _, d := range devices {
		list = append(list, deviceEntry{ID: d.ID, PublicKey: base64.StdEncoding.EncodeToString(d.PublicKey)})
	}
	if slices.Equal(list, w.list) {
		return false
	}
	w.list = list
	w.version++
	return true
}

// watchDevices returns the device watch and starts it on first use. The
// first read runs here, so the first link already gets the real list. A
// first read that fails leaves the list empty until a read works.
func (h *Hub) watchDevices() (*deviceWatch, error) {
	h.mu.Lock()
	w, closed := h.devices, h.closed
	h.mu.Unlock()
	if closed {
		return nil, errHubClosed
	}
	if w != nil {
		return w, nil
	}
	store, err := trust.New(h.Dir, trust.WithLogger(h.log()))
	if err != nil {
		return nil, err
	}
	w = &deviceWatch{store: store, done: make(chan struct{}), kick: make(chan struct{}, 1), list: []deviceEntry{}}
	w.poll(h)
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return nil, errHubClosed
	}
	if h.devices != nil {
		// Another link started it first.
		return h.devices, nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	h.devices, h.stopDevices = w, cancel
	go h.runDevices(ctx, w)
	return w, nil
}

// runDevices reads devices.json at each poll, and when DevicesChanged
// asks, until ctx ends. It tells every link about a change.
func (h *Hub) runDevices(ctx context.Context, w *deviceWatch) {
	defer close(w.done)
	interval := h.devicePoll
	if interval <= 0 {
		interval = trust.PollInterval
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-w.kick:
		}
		if w.poll(h) {
			h.notifyDevices()
		}
	}
}

// DevicesChanged reads devices.json at once and sends a changed list to
// every link. The server's local endpoint calls it after it paired,
// renamed or revoked a device, so agents need not wait for the next poll.
// Changes from the command line wait for the poll. It does not block.
// Before the first link nothing runs: that link reads devices.json itself.
func (h *Hub) DevicesChanged() {
	h.mu.Lock()
	w := h.devices
	h.mu.Unlock()
	if w == nil {
		return
	}
	select {
	case w.kick <- struct{}{}:
	default:
		// A read is due already. It sees this change too.
	}
}

// notifyDevices wakes the device push of every registered link. A link
// registered after this call checks the version when its push starts.
func (h *Hub) notifyDevices() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, l := range h.links {
		select {
		case l.devicesChanged <- struct{}{}:
		default:
		}
	}
}

// pushDevices sends the device list each time it changes, until the link
// ends. sent is the version the link sent before it was registered. A
// failed send ends the link.
func (l *link) pushDevices(w *deviceWatch, sent uint64) {
	for {
		version, list := w.current()
		if version != sent {
			if err := l.send(deviceList{Kind: kindDevices, Devices: list}); err != nil {
				return
			}
			sent = version
		}
		select {
		case <-l.ctx.Done():
			return
		case <-l.devicesChanged:
		}
	}
}

// NodeKeys returns the node key the hub pinned for each registered machine
// that is not revoked, ordered by machine ID. The local endpoint answers
// node-key:list with it. It leaves out an entry that would not pass the
// wire checks, such as one edited by hand, and a machine ID that appears
// twice, since either pin may be the wrong one. It holds at most
// protocol.NodeKeysMax keys. Edit refuses more enabled machines than that,
// so only a registry edited by hand loses keys here, and that is logged.
func (h *Hub) NodeKeys() ([]protocol.NodeKeyInfo, error) {
	records, err := Records(h.Dir)
	if err != nil {
		return nil, err
	}
	seen := make(map[string]int, len(records))
	for _, r := range records {
		seen[r.ID]++
	}
	keys := []protocol.NodeKeyInfo{}
	for _, r := range records {
		if r.Revoked || r.NodeKey == "" || seen[r.ID] > 1 {
			continue
		}
		info := protocol.NodeKeyInfo{MachineID: r.ID, Name: r.Name, PublicKey: r.NodeKey}
		if info.Validate() != nil {
			h.log().Warn("pinned node key left out of node-key:listed", "machine", r.ID)
			continue
		}
		keys = append(keys, info)
	}
	slices.SortFunc(keys, func(a, b protocol.NodeKeyInfo) int { return strings.Compare(a.MachineID, b.MachineID) })
	if len(keys) > protocol.NodeKeysMax {
		h.log().Error("too many pinned node keys, browsers cannot open the machines left out. Revoke machines until no more are enabled than the most", "keys", len(keys), "most", protocol.NodeKeysMax, "leftOut", len(keys)-protocol.NodeKeysMax)
		keys = keys[:protocol.NodeKeysMax]
	}
	return keys, nil
}

// encodeKey is the form the registry pins and the wire carries: pk in
// standard base64.
func encodeKey(pk *seal.PublicKey) string {
	return base64.StdEncoding.EncodeToString(pk.Bytes())
}

// parseNodeKey checks the node key of an agent hello and returns it in
// the form the registry pins.
func parseNodeKey(text string) (string, error) {
	b, err := base64.StdEncoding.Strict().DecodeString(text)
	if err != nil {
		return "", err
	}
	pk, err := seal.ParsePublicKey(b)
	if err != nil {
		return "", err
	}
	return encodeKey(pk), nil
}

// errDevices ends a link whose hub sent a device list that is not valid.
var errDevices = errors.New("invalid device list from the hub")

// takeDevices checks a device list from the hub and hands it to the node.
// Each entry needs a key that parses and the ID that key derives. No entry
// may repeat and the list holds at most trust.MaxDevices entries. The
// caller ends the link on an error, and with it the list.
func (a *Agent) takeDevices(m controlMessage) error {
	if m.Ticket != "" || m.Devices == nil {
		return errDevices
	}
	list := *m.Devices
	if len(list) > trust.MaxDevices {
		return fmt.Errorf("%w: %d devices, at most %d", errDevices, len(list), trust.MaxDevices)
	}
	keys := make([]*seal.PublicKey, 0, len(list))
	seen := make(map[string]bool, len(list))
	for i, d := range list {
		b, err := base64.StdEncoding.Strict().DecodeString(d.PublicKey)
		if err != nil {
			return fmt.Errorf("%w: device %d: key is not base64", errDevices, i)
		}
		pk, err := seal.ParsePublicKey(b)
		if err != nil {
			return fmt.Errorf("%w: device %d: %w", errDevices, i, err)
		}
		if d.ID != pk.DeviceID() {
			return fmt.Errorf("%w: device %d: ID does not match its key", errDevices, i)
		}
		if seen[d.ID] {
			return fmt.Errorf("%w: device %s appears twice", errDevices, d.ID)
		}
		seen[d.ID] = true
		keys = append(keys, pk)
	}
	if a.Devices == nil {
		return nil
	}
	if err := a.Devices.Replace(keys); err != nil {
		return fmt.Errorf("%w: %w", errDevices, err)
	}
	return nil
}

// clearDevices empties the list at the end of a link. The next link sends
// a new one before any stream opens.
func (a *Agent) clearDevices() {
	if a.Devices != nil {
		_ = a.Devices.Replace(nil)
	}
}
