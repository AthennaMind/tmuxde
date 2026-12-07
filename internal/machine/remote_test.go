package machine

import (
	"testing"

	"tmuxde/internal/seal"
)

func TestNodeFrame(t *testing.T) {
	data := seal.Header{Channel: seal.ChannelNode, Kind: seal.KindData, Seq: 7}.Append(nil)
	for _, tt := range []struct {
		name  string
		frame []byte
		want  bool
	}{
		{"node data", append(data, make([]byte, seal.TagSize)...), true},
		{"node alert", seal.AlertFrame(seal.ChannelNode, seal.AlertUnpaired), true},
		{"hub channel", seal.AlertFrame(seal.ChannelHub, seal.AlertAuth), false},
		{"control channel", seal.AlertFrame(seal.ChannelControl, seal.AlertAuth), false},
		{"old version", append([]byte{1}, data[1:]...), false},
		{"short", data[:seal.HeaderSize-1], false},
		{"json", []byte(`{"type":"pong","timestamp":1}`), false},
	} {
		if got := nodeFrame(tt.frame); got != tt.want {
			t.Errorf("%s: nodeFrame = %v, want %v", tt.name, got, tt.want)
		}
	}
}
