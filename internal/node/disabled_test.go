package node

import (
	"errors"
	"testing"

	"tmuxde/internal/protocol/client"
)

// A disabled node opens and closes connections and fails every message.
func TestDisabled(t *testing.T) {
	var n Node = Disabled{}
	if err := n.Open(t.Context(), 1, nil); err != nil {
		t.Fatal(err)
	}
	for _, msg := range []client.Message{
		&client.SessionList{Type: "session:list"},
		&client.FileOpen{Type: "file:open", Path: "/etc/passwd"},
		&client.TerminalInput{Type: "terminal:input", Data: "ls\r"},
	} {
		if err := n.Handle(t.Context(), 1, msg); !errors.Is(err, ErrDisabled) {
			t.Errorf("%s: got %v, want ErrDisabled", msg.WireType(), err)
		}
	}
	n.Close(1)
	if _, ok := n.(FileOpener); ok {
		t.Fatal("a disabled node opens files")
	}
}
