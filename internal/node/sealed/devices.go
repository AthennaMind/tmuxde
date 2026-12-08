package sealed

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// Device management. A paired device lists, renames and revokes the
// devices of this machine and makes pairing codes. The Endpoint answers
// these messages itself, never the inner node, since they act on the trust
// store and on the identity of the calling device. Every action names the
// calling device in the log, and new codes name it as their creator, so a
// device paired with one names it in addedBy.
//
// Devices pair with the server only. An agent's Endpoint reads its devices
// from a read only source and refuses these messages. The server's own
// Endpoint also answers node-key:list with the node keys the hub pinned,
// so a browser paired with the server learns the key of every agent.

// Error codes of failed device messages. CodeHandlerError covers a trust
// store that cannot be read or written.
const (
	// CodeDeviceNotFound answers a rename or revoke of an unknown ID.
	CodeDeviceNotFound = "DEVICE_NOT_FOUND"
	// CodeInvalidName answers a rename to a blank name.
	CodeInvalidName = "INVALID_NAME"
	// CodeBusy answers a pairing code past the node limits.
	CodeBusy = "BUSY"
)

// Texts of failed device messages. They are safe to show and name no file.
const (
	textDeviceNotFound = "This machine has no paired device with this ID."
	textInvalidName    = "A device name needs 1 to 64 characters without control characters."
	textBusy           = "This machine made too many pairing codes. Try again in a few minutes."
	textDevicesFailed  = "This machine could not read or change its paired devices."
	textServerDevices  = "Devices pair with the server. This machine trusts the devices paired there."
	textNoNodeKeys     = "Only the server lists the node keys of its machines."
	textNodeKeysFailed = "The server could not read its machine registry."
)

// deviceMessage answers a device management message and reports true. It
// reports false for every other message.
func (c *conn) deviceMessage(ctx context.Context, msg client.Message) (bool, error) {
	switch msg.(type) {
	case *client.NodeKeyList:
		return true, c.sendNodeKeys(ctx)
	case *client.DeviceList, *client.DeviceRename, *client.DeviceRevoke, *client.PairCreate:
		if c.e.readOnly {
			return true, c.reply(ctx, CodeInvalidMessage, textServerDevices)
		}
	}
	switch m := msg.(type) {
	case *client.DeviceList:
		return true, c.sendDevices(ctx)
	case *client.DeviceRename:
		return true, c.renameDevice(ctx, m)
	case *client.DeviceRevoke:
		return true, c.revokeDevice(ctx, m)
	case *client.PairCreate:
		return true, c.createPairing(ctx)
	}
	return false, nil
}

// actor returns the ID of the calling device. Only device mode opens the
// inner node, so an open connection always has one.
func (c *conn) actor() (string, error) {
	id := c.device()
	if id == "" {
		return "", ErrClosed
	}
	return id, nil
}

// sendDevices answers with the paired devices and marks the caller.
func (c *conn) sendDevices(ctx context.Context) error {
	self, err := c.actor()
	if err != nil {
		return err
	}
	list, err := c.e.store.Devices()
	if err != nil {
		c.e.logger.Error("paired devices unreadable", "error", err)
		return c.reply(ctx, CodeHandlerError, textDevicesFailed)
	}
	devices := make([]protocol.DeviceInfo, 0, len(list))
	for _, d := range list[:min(len(list), protocol.DevicesMax)] {
		devices = append(devices, protocol.DeviceInfo{
			ID:      d.ID,
			Name:    fitText(d.Name, protocol.DeviceListedNameMax, defaultDeviceName),
			Added:   d.Added.UTC().Format(time.RFC3339),
			AddedBy: fitText(d.AddedBy, protocol.DeviceAddedByMax, ""),
			Current: d.ID == self,
		})
	}
	return c.answer(ctx, &server.DeviceListed{Type: "device:listed", Devices: devices})
}

func (c *conn) renameDevice(ctx context.Context, m *client.DeviceRename) error {
	self, err := c.actor()
	if err != nil {
		return err
	}
	if _, err := trust.CleanDeviceName(m.Name); err != nil {
		return c.reply(ctx, CodeInvalidName, textInvalidName)
	}
	if _, err := c.e.store.RenameDevice(m.ID, m.Name); err != nil {
		return c.storeFailed(ctx, "rename device", err)
	}
	c.e.logger.Info("device renamed", "device", m.ID, "by", self)
	c.e.changed()
	return c.sendDevices(ctx)
}

// revokeDevice removes a device, answers with the devices left, then
// closes every socket of the revoked device. A device may revoke itself:
// its own socket closes right after the answer.
func (c *conn) revokeDevice(ctx context.Context, m *client.DeviceRevoke) error {
	self, err := c.actor()
	if err != nil {
		return err
	}
	if m.ID == self {
		// The sweep must not close this socket before the answer is out.
		c.setRevoking(true)
	}
	if _, err := c.e.store.RevokeDevice(m.ID); err != nil {
		c.setRevoking(false)
		return c.storeFailed(ctx, "revoke device", err)
	}
	c.e.logger.Info("device revoked", "device", m.ID, "by", self)
	c.e.changed()
	err = c.sendDevices(ctx)
	c.e.closeDevice(m.ID)
	return err
}

func (c *conn) setRevoking(v bool) {
	c.mu.Lock()
	c.revoking = v
	c.mu.Unlock()
}

// isRevoking reports a connection that revokes its own device right now.
func (c *conn) isRevoking() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.revoking
}

func (c *conn) createPairing(ctx context.Context) error {
	self, err := c.actor()
	if err != nil {
		return err
	}
	code, err := c.e.store.CreatePairing("device " + self)
	if err != nil {
		return c.storeFailed(ctx, "create pairing code", err)
	}
	c.e.logger.Info("pairing code created", "code", code.ID, "by", self)
	return c.answer(ctx, &server.PairCreated{
		Type:    "pair:created",
		Code:    code.Text,
		Expires: code.Expires.UTC().Format(time.RFC3339),
	})
}

// sendNodeKeys answers node-key:list with the node keys the hub pinned for
// its agents. Only an Endpoint made WithNodeKeys answers it.
func (c *conn) sendNodeKeys(ctx context.Context) error {
	self, err := c.actor()
	if err != nil {
		return err
	}
	if c.e.nodeKeys == nil {
		return c.reply(ctx, CodeInvalidMessage, textNoNodeKeys)
	}
	keys, err := c.e.nodeKeys()
	if err != nil {
		c.e.logger.Error("node keys unavailable", "by", self, "error", err)
		return c.reply(ctx, CodeHandlerError, textNodeKeysFailed)
	}
	if keys == nil {
		keys = []protocol.NodeKeyInfo{}
	}
	return c.answer(ctx, &server.NodeKeyListed{Type: "node-key:listed", Keys: keys})
}

// storeFailed answers a trust store error with its code. Errors without
// one are logged and get a fixed text.
func (c *conn) storeFailed(ctx context.Context, action string, err error) error {
	switch {
	case errors.Is(err, trust.ErrUnknownDevice):
		return c.reply(ctx, CodeDeviceNotFound, textDeviceNotFound)
	case errors.Is(err, trust.ErrBusy):
		return c.reply(ctx, CodeBusy, textBusy)
	}
	c.e.logger.Error("device message failed", "action", action, "error", err)
	return c.reply(ctx, CodeHandlerError, textDevicesFailed)
}

// answer sends one reply. Like reply, only a broken session is fatal. A
// reply that does not validate is logged and answered with an error.
func (c *conn) answer(ctx context.Context, msg server.Message) error {
	err := sink{c}.Send(ctx, msg)
	if errors.Is(err, protocol.ErrInvalid) {
		c.e.logger.Error("device answer invalid", "type", msg.WireType(), "error", err)
		return c.reply(ctx, CodeHandlerError, textDevicesFailed)
	}
	if err == nil || errors.Is(err, seal.ErrTooLarge) || ctx.Err() != nil {
		return nil
	}
	return err
}

// closeDevice ends every open connection of device id and closes their
// files. The sweep would do the same within one poll. This does it at once.
func (e *Endpoint) closeDevice(id string) {
	e.mu.Lock()
	var matched []*conn
	for _, c := range e.conns {
		if c.device() == id {
			matched = append(matched, c)
		}
	}
	e.mu.Unlock()
	for _, c := range matched {
		e.logger.Info("device revoked, closing connection", "conn", uint64(c.id), "device", id)
		c.revoke()
	}
}

// fitText makes a stored value fit the wire: a blank value becomes
// fallback and a long one is cut at a character boundary. Values the store
// wrote fit already. This covers a devices.json edited by hand.
func fitText(s string, limit int, fallback string) string {
	if strings.TrimSpace(s) == "" {
		return fallback
	}
	for protocol.Length(s) > limit {
		_, size := utf8.DecodeLastRuneInString(s)
		s = s[:len(s)-size]
	}
	return s
}
