package server

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"

	"tmuxde/internal/protocol"
)

// Device answers never log a pairing code or device names.
func TestDeviceLogRedacts(t *testing.T) {
	const code = "AB2CA-AEAQC-AMBAF-AYDQI-BEBIF-AYDQA"
	const name = "hunter2-canary-value"
	for _, msg := range []Message{
		&PairCreated{Type: "pair:created", Code: code, Expires: "2026-12-07T10:25:00Z"},
		&DeviceListed{Type: "device:listed", Devices: []protocol.DeviceInfo{{ID: "4f2a9c01d3b7e85a6c0f1e2d3b4a5968", Name: name, Added: "2026-12-07T10:15:00Z"}}},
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
