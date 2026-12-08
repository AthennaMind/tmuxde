package machine

import "tmuxde/internal/hub/admit"

// Control handshakes are unauthenticated until the token check, and each
// one costs the hub a decapsulation. Every /_agent upgrade first takes a
// handshake slot: at most maxPendingHandshakes sockets wait in their
// handshake at once. One more gets 503 before the upgrade. A socket gives
// its slot back once its token check ends, before any close handshake, and
// holds it at most handshakeTimeout. No limit keys on the client address:
// agents often share one behind NAT.
const maxPendingHandshakes = 64

// newHandshakeGate returns the cap on control sockets in handshake.
func newHandshakeGate() *admit.Gate {
	return admit.NewGate(maxPendingHandshakes)
}
