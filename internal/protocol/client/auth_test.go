package client

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"tmuxde/internal/protocol"
)

func TestDecodeAuthGroup(t *testing.T) {
	tests := []struct {
		name    string
		input   string
		want    *Ping
		wantErr string
	}{
		{name: "ping", input: `{"type":"ping","timestamp":1791795723456}`, want: &Ping{Type: "ping", Timestamp: 1791795723456}},
		{name: "ping fraction", input: `{"type":"ping","timestamp":12.5}`, want: &Ping{Type: "ping", Timestamp: 12.5}},
		{name: "ping no timestamp", input: `{"type":"ping"}`, wantErr: "timestamp: required"},
		{name: "ping string timestamp", input: `{"type":"ping","timestamp":"1"}`, wantErr: "cannot unmarshal"},
		// The hub handshake replaced the token message.
		{name: "auth is gone", input: `{"type":"auth","token":"0123456789abcdef"}`, wantErr: `unknown message type: "auth"`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := Decode([]byte(tt.input))
			if tt.wantErr != "" {
				if !errors.Is(err, protocol.ErrInvalid) && !errors.Is(err, protocol.ErrUnknownType) || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("error %v, want %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if g, ok := got.(*Ping); !ok || *g != *tt.want {
				t.Fatalf("got %#v, want %#v", got, tt.want)
			}
		})
	}
}

func TestAuthOffTheWire(t *testing.T) {
	if slices.Contains(Types(), "auth") {
		t.Fatal("auth is still a registered client type")
	}
	if _, ok := New("auth"); ok {
		t.Fatal("New built an auth message")
	}
}

func TestPingValidateType(t *testing.T) {
	if err := (&Ping{}).Validate(); err == nil {
		t.Fatal("empty type accepted")
	}
}
