package server

import (
	"errors"
	"log/slog"

	"tmuxde/internal/protocol"
)

var deviceTypes = map[string]func() Message{
	"device:listed":  func() Message { return &DeviceListed{} },
	"device:invited": func() Message { return &DeviceInvited{} },
	"pair:created":   func() Message { return &PairCreated{} },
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

// DeviceInvited answers device:invite once the invite is stored. Expires is
// an RFC 3339 timestamp.
type DeviceInvited struct {
	Type    string `json:"type"`
	CodeID  string `json:"codeId"`
	Expires string `json:"expires"`
}

func (*DeviceInvited) WireType() string { return "device:invited" }
func (m *DeviceInvited) Validate() error {
	return errors.Join(
		protocol.Literal("type", m.Type, "device:invited"),
		protocol.Pattern("codeId", m.CodeID, protocol.PairCodeIDPattern),
		protocol.LengthBetween("expires", m.Expires, 1, protocol.DeviceTimeMax),
	)
}
