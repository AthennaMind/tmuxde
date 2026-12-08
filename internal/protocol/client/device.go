package client

import (
	"errors"
	"log/slog"

	"tmuxde/internal/protocol"
)

var deviceTypes = map[string]func() Message{
	"device:list":   func() Message { return &DeviceList{} },
	"device:rename": func() Message { return &DeviceRename{} },
	"device:revoke": func() Message { return &DeviceRevoke{} },
	"pair:create":   func() Message { return &PairCreate{} },
	"node-key:list": func() Message { return &NodeKeyList{} },
}

// DeviceList asks for the paired devices of the machine. The node answers
// device:listed.
type DeviceList struct {
	Type string `json:"type"`
}

func (*DeviceList) WireType() string { return "device:list" }
func (m *DeviceList) Validate() error {
	return protocol.Literal("type", m.Type, "device:list")
}

// DeviceRename sets the name of a paired device. The node answers
// device:listed.
type DeviceRename struct {
	Type string `json:"type"`
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (*DeviceRename) WireType() string { return "device:rename" }
func (m *DeviceRename) Validate() error {
	return errors.Join(
		protocol.Literal("type", m.Type, "device:rename"),
		protocol.Pattern("id", m.ID, protocol.DeviceIDPattern),
		protocol.LengthBetween("name", m.Name, 1, protocol.DeviceNameMax),
		protocol.Pattern("name", m.Name, protocol.DeviceNamePattern),
	)
}
func (m *DeviceRename) LogValue() slog.Value {
	return slog.GroupValue(slog.String("type", m.Type), slog.String("id", m.ID), slog.Int("nameLength", len(m.Name)))
}

// DeviceRevoke removes a paired device and closes its sockets. A device
// may revoke itself. The node answers device:listed first.
type DeviceRevoke struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

func (*DeviceRevoke) WireType() string { return "device:revoke" }
func (m *DeviceRevoke) Validate() error {
	return errors.Join(
		protocol.Literal("type", m.Type, "device:revoke"),
		protocol.Pattern("id", m.ID, protocol.DeviceIDPattern),
	)
}

// PairCreate asks the machine for a new pairing code. The node answers
// pair:created.
type PairCreate struct {
	Type string `json:"type"`
}

func (*PairCreate) WireType() string { return "pair:create" }
func (m *PairCreate) Validate() error {
	return protocol.Literal("type", m.Type, "pair:create")
}

// NodeKeyList asks the server for the node keys of the agents. Only the
// sealed endpoint of the server, machine ID "local", answers it, with
// node-key:listed. Agents answer INVALID_MESSAGE.
type NodeKeyList struct {
	Type string `json:"type"`
}

func (*NodeKeyList) WireType() string { return "node-key:list" }
func (m *NodeKeyList) Validate() error {
	return protocol.Literal("type", m.Type, "node-key:list")
}
