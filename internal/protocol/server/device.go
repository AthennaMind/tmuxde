package server

import (
	"errors"
	"fmt"
	"log/slog"

	"tmuxde/internal/protocol"
)

var deviceTypes = map[string]func() Message{
	"device:listed":   func() Message { return &DeviceListed{} },
	"pair:created":    func() Message { return &PairCreated{} },
	"node-key:listed": func() Message { return &NodeKeyListed{} },
}

// DeviceListed answers device:list, device:rename and device:revoke with
// the paired devices of the machine, in the order they were added.
type DeviceListed struct {
	Type    string                `json:"type"`
	Devices []protocol.DeviceInfo `json:"devices"`
}

func (*DeviceListed) WireType() string { return "device:listed" }
func (m *DeviceListed) Validate() error {
	return errors.Join(
		protocol.Literal("type", m.Type, "device:listed"),
		protocol.RequiredSlice("devices", m.Devices),
		protocol.MaxItems("devices", m.Devices, protocol.DevicesMax),
		protocol.Each("devices", m.Devices),
	)
}

// LogValue leaves out device names.
func (m *DeviceListed) LogValue() slog.Value {
	return slog.GroupValue(slog.String("type", m.Type), slog.Int("devices", len(m.Devices)))
}

// PairCreated answers pair:create. Code is the full pairing code with its
// secret. Expires is an RFC 3339 timestamp.
type PairCreated struct {
	Type    string `json:"type"`
	Code    string `json:"code"`
	Expires string `json:"expires"`
}

func (*PairCreated) WireType() string { return "pair:created" }
func (m *PairCreated) Validate() error {
	return errors.Join(
		protocol.Literal("type", m.Type, "pair:created"),
		protocol.Pattern("code", m.Code, protocol.PairCodeTextPattern),
		protocol.LengthBetween("expires", m.Expires, 1, protocol.DeviceTimeMax),
	)
}

// LogValue leaves out the code.
func (m *PairCreated) LogValue() slog.Value {
	return slog.GroupValue(slog.String("type", m.Type), slog.String("expires", m.Expires))
}

// NodeKeyListed answers node-key:list on the sealed endpoint of the server.
// It holds one entry per registered agent that is not revoked and whose
// node key the hub pinned, ordered by machine ID. The server itself,
// "local", is not listed. A machine ID appears at most once.
type NodeKeyListed struct {
	Type string                 `json:"type"`
	Keys []protocol.NodeKeyInfo `json:"keys"`
}

func (*NodeKeyListed) WireType() string { return "node-key:listed" }
func (m *NodeKeyListed) Validate() error {
	return errors.Join(
		protocol.Literal("type", m.Type, "node-key:listed"),
		protocol.RequiredSlice("keys", m.Keys),
		protocol.MaxItems("keys", m.Keys, protocol.NodeKeysMax),
		protocol.Each("keys", m.Keys),
		uniqueMachines(m.Keys),
	)
}

// uniqueMachines refuses a machine ID that an earlier entry holds.
func uniqueMachines(keys []protocol.NodeKeyInfo) error {
	var errs []error
	seen := make(map[string]bool, len(keys))
	for i, k := range keys {
		if seen[k.MachineID] {
			errs = append(errs, &protocol.FieldError{Field: fmt.Sprintf("keys[%d].machineId", i), Reason: "must not repeat a machine"})
		}
		seen[k.MachineID] = true
	}
	return errors.Join(errs...)
}

// LogValue leaves out names and keys.
func (m *NodeKeyListed) LogValue() slog.Value {
	return slog.GroupValue(slog.String("type", m.Type), slog.Int("keys", len(m.Keys)))
}
