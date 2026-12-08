package protocol

import (
	"errors"
	"regexp"
)

// Device management, ported from ui/src/protocol/devices.ts. A paired
// device lists, renames and revokes the devices of one machine and makes
// pairing codes. It also asks the server for the node keys of the agents.
// The messages travel sealed on channel N and the sealed endpoint of the
// node answers them. The messages live in the client and server packages.
// This file holds what both sides share.

// Device message limits.
const (
	// DeviceNameMax is the longest name device:rename sets, in UTF-16
	// units.
	DeviceNameMax = 64
	// DeviceListedNameMax is the longest name device:listed carries. The
	// trust store counts 64 characters, which can be 128 UTF-16 units.
	DeviceListedNameMax = 128
	// DeviceAddedByMax is the longest addedBy value.
	DeviceAddedByMax = 256
	// DeviceTimeMax is the longest added or expires timestamp.
	DeviceTimeMax = 64
	// DevicesMax is the most devices one machine lists.
	DevicesMax = 256
	// NodeKeyNameMax is the longest machine name node-key:listed carries.
	// The machine registry allows 128 bytes, which is at most 128 UTF-16
	// units.
	NodeKeyNameMax = 128
	// NodeKeysMax is the most node keys node-key:listed carries.
	NodeKeysMax = 256
	// NodeKeyTextLength is the length of pk_A in standard base64: 1216
	// bytes make 1624 characters.
	NodeKeyTextLength = 1624
)

var (
	// DeviceIDPattern is a device ID: 16 bytes as lowercase hex.
	DeviceIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)
	// DeviceNamePattern refuses control characters and bidi controls in a
	// new name. Bidi marks and overrides could make one name read as
	// another.
	DeviceNamePattern = regexp.MustCompile(`^[^\p{Cc}\x{061C}\x{200E}\x{200F}\x{202A}-\x{202E}\x{2066}-\x{2069}]*$`)
	// PairCodeTextPattern is a full pairing code as shown: six groups of
	// five base32 characters.
	PairCodeTextPattern = regexp.MustCompile(`^[A-Z2-7]{5}(-[A-Z2-7]{5}){5}$`)
	// NodeKeyPattern is the alphabet and end of pk_A in standard base64.
	// 1216 bytes leave one byte for the last group, so it ends in A, Q, g
	// or w and then "==". NodeKeyTextLength checks the length, since RE2
	// caps a repeat at 1000.
	NodeKeyPattern = regexp.MustCompile(`^[A-Za-z0-9+/]*[AQgw]==$`)
)

// DeviceInfo mirrors DeviceInfoSchema. Added is an RFC 3339 timestamp.
// Current marks the device that asked.
type DeviceInfo struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Added   string `json:"added"`
	AddedBy string `json:"addedBy"`
	Current bool   `json:"current"`
}

func (d DeviceInfo) Validate() error {
	return errors.Join(
		Pattern("id", d.ID, DeviceIDPattern),
		LengthBetween("name", d.Name, 1, DeviceListedNameMax),
		LengthBetween("added", d.Added, 1, DeviceTimeMax),
		MaxLength("addedBy", d.AddedBy, DeviceAddedByMax),
	)
}

// NodeKeyInfo mirrors NodeKeyInfoSchema: the pinned node key of one agent.
// PublicKey is pk_A in standard base64. The server never lists its own
// machine, "local".
type NodeKeyInfo struct {
	MachineID string `json:"machineId"`
	Name      string `json:"name"`
	PublicKey string `json:"publicKey"`
}

func (k NodeKeyInfo) Validate() error {
	var local error
	if k.MachineID == "local" {
		local = &FieldError{Field: "machineId", Reason: "must not be local"}
	}
	return errors.Join(
		Pattern("machineId", k.MachineID, MachineIDPattern),
		local,
		LengthBetween("name", k.Name, 1, NodeKeyNameMax),
		LengthBetween("publicKey", k.PublicKey, NodeKeyTextLength, NodeKeyTextLength),
		Pattern("publicKey", k.PublicKey, NodeKeyPattern),
	)
}
