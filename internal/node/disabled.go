package node

import (
	"context"
	"errors"

	"tmuxde/internal/protocol/client"
)

// ErrDisabled answers every message to a Disabled node.
var ErrDisabled = errors.New("this server runs no local machine")

// Disabled is a node without tmux, files or repositories. A server with
// TMUXDE_LOCAL_NODE=false still runs its sealed endpoint, machine ID
// local, over one. Browsers pair with that endpoint, manage devices on it
// and read the node keys of the agents from it. Every node message gets
// ErrDisabled.
type Disabled struct{}

var _ Node = Disabled{}

// Open accepts the connection. It never sends anything.
func (Disabled) Open(context.Context, ConnID, Sink) error { return nil }

// Handle answers every message with ErrDisabled.
func (Disabled) Handle(context.Context, ConnID, client.Message) error { return ErrDisabled }

// Close has nothing to release.
func (Disabled) Close(ConnID) {}
