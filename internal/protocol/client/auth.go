package client

import "tmuxde/internal/protocol"

// authTypes holds the keep-alive message. Authentication is the hub
// handshake on channel H, so no client message carries a token.
var authTypes = map[string]func() Message{
	"ping": func() Message { return &Ping{} },
}

// Ping asks for a pong. Timestamp is the client clock in milliseconds and
// comes back unchanged.
type Ping struct {
	Type      string  `json:"type"`
	Timestamp float64 `json:"timestamp"`
}

func (*Ping) WireType() string { return "ping" }

func (m *Ping) Validate() error {
	return protocol.Literal("type", m.Type, "ping")
}
