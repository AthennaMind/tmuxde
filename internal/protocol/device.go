package protocol

import (
	"errors"
	"regexp"
)

// Device management, ported from ui/src/protocol/devices.ts. A paired
// device lists, renames and revokes the devices of one machine, makes
// pairing codes and registers invites. The messages travel sealed on
// channel N and the sealed endpoint of the node answers them. The messages
// live in the client and server packages. This file holds what both sides
// share.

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
)

var (
	// DeviceIDPattern is a device ID: 16 bytes as lowercase hex.
	DeviceIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)
	// DeviceNamePattern refuses control characters and bidi controls in a
	// new name. Bidi marks and overrides could make one name read as
	// another.
	DeviceNamePattern = regexp.MustCompile(`^[^\p{Cc}\x{061C}\x{200E}\x{200F}\x{202A}-\x{202E}\x{2066}-\x{2069}]*$`)
	// PairCodeIDPattern is the public ID of a pairing code.
	PairCodeIDPattern = regexp.MustCompile(`^[A-Z2-7]{4}$`)
	// PairCodeTextPattern is a full pairing code as shown: six groups of
	// five base32 characters.
	PairCodeTextPattern = regexp.MustCompile(`^[A-Z2-7]{5}(-[A-Z2-7]{5}){5}$`)
	// InvitePSKPattern is psk_pair in standard base64: 32 bytes.
	InvitePSKPattern = regexp.MustCompile(`^[A-Za-z0-9+/]{43}=$`)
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
