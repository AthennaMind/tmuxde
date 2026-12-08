package server

import (
	"bytes"
	"encoding/base64"
	"log/slog"
	"strings"
	"testing"

	"tmuxde/internal/protocol"
	"tmuxde/internal/seal"
)

// Device answers never log a pairing code, device names or machine names.
func TestDeviceLogRedacts(t *testing.T) {
	const code = "AB2CA-AEAQC-AMBAF-AYDQI-BEBIF-AYDQA"
	const name = "hunter2-canary-value"
	for _, msg := range []Message{
		&PairCreated{Type: "pair:created", Code: code, Expires: "2026-12-07T10:25:00Z"},
		&DeviceListed{Type: "device:listed", Devices: []protocol.DeviceInfo{{ID: "4f2a9c01d3b7e85a6c0f1e2d3b4a5968", Name: name, Added: "2026-12-07T10:15:00Z"}}},
		&NodeKeyListed{Type: "node-key:listed", Keys: []protocol.NodeKeyInfo{{MachineID: "alpha", Name: name, PublicKey: "AAAA"}}},
	} {
		var buf bytes.Buffer
		slog.New(slog.NewJSONHandler(&buf, nil)).Info("message", "msg", msg)
		out := buf.String()
		if strings.Contains(out, code) || strings.Contains(out, "AEAQC") || strings.Contains(out, name) {
			t.Fatalf("secret in log: %s", out)
		}
		if !strings.Contains(out, `"type":"`+msg.WireType()+`"`) {
			t.Fatalf("type missing from log: %s", out)
		}
	}
}

// node-key:listed carries pk_A in standard base64, exactly
// seal.PublicKeySize bytes, whatever its last byte.
func TestNodeKeyListedKeySize(t *testing.T) {
	if got := base64.StdEncoding.EncodedLen(seal.PublicKeySize); got != protocol.NodeKeyTextLength {
		t.Fatalf("pk_A is %d base64 characters, NodeKeyTextLength is %d", got, protocol.NodeKeyTextLength)
	}
	for _, size := range []int{seal.PublicKeySize - 1, seal.PublicKeySize, seal.PublicKeySize + 1} {
		for _, last := range []byte{0x00, 0x01, 0x7f, 0xff} {
			raw := bytes.Repeat([]byte{0x5a}, size)
			raw[size-1] = last
			msg := &NodeKeyListed{Type: "node-key:listed", Keys: []protocol.NodeKeyInfo{
				{MachineID: "3f9a1c7e5b2d4086a1e3c5f7", Name: "alpha", PublicKey: base64.StdEncoding.EncodeToString(raw)},
			}}
			err := msg.Validate()
			if want := size == seal.PublicKeySize; (err == nil) != want {
				t.Errorf("%d bytes ending in %#x: %v", size, last, err)
			}
		}
	}
}

// node-key:listed never lists the server itself or one machine twice.
func TestNodeKeyListedMachines(t *testing.T) {
	key := base64.StdEncoding.EncodeToString(make([]byte, seal.PublicKeySize))
	for _, tc := range []struct {
		name  string
		ids   []string
		field string
	}{
		{"local", []string{"local"}, "keys[0].machineId"},
		{"duplicate", []string{"alpha", "beta", "alpha"}, "keys[2].machineId"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			msg := &NodeKeyListed{Type: "node-key:listed", Keys: []protocol.NodeKeyInfo{}}
			for _, id := range tc.ids {
				msg.Keys = append(msg.Keys, protocol.NodeKeyInfo{MachineID: id, Name: id, PublicKey: key})
			}
			err := msg.Validate()
			if err == nil || !strings.Contains(err.Error(), tc.field+":") {
				t.Fatalf("got %v, want an error for %s", err, tc.field)
			}
		})
	}
}
