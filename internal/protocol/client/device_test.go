package client

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"
)

// Device messages never log the invite PSK or a new device name.
func TestDeviceLogRedacts(t *testing.T) {
	const psk = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
	const name = "hunter2-canary-value"
	for _, msg := range []Message{
		&DeviceInvite{Type: "device:invite", CodeID: "AB2C", PSK: psk},
		&DeviceRename{Type: "device:rename", ID: "4f2a9c01d3b7e85a6c0f1e2d3b4a5968", Name: name},
	} {
		var buf bytes.Buffer
		slog.New(slog.NewJSONHandler(&buf, nil)).Info("message", "msg", msg)
		out := buf.String()
		if strings.Contains(out, psk) || strings.Contains(out, name) {
			t.Fatalf("secret in log: %s", out)
		}
		if !strings.Contains(out, `"type":"`+msg.WireType()+`"`) {
			t.Fatalf("type missing from log: %s", out)
		}
	}
}
