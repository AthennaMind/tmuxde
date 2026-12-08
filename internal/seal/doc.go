// Package seal implements tmuxde wire encryption, version 2.
//
// It holds the hybrid KEM (ML-KEM-768 plus X25519 with the X-Wing
// combiner), the frame format, the record layer, the four handshakes,
// pairing codes, update stream keys and file chunks. The wire spec is the
// Wire encryption section of ui/src/protocol/PROTOCOL.md. Cross-language
// vectors live in ui/src/protocol/fixtures/seal.
//
// Handshakes:
//
//   - Device mode on channel N: a paired browser proves device key D and
//     checks node key A.
//   - Pair mode on channel N: a browser proves a pairing code.
//   - Hub mode on channel H: a browser proves AUTH_TOKEN to the hub.
//   - Control mode on channel C: an agent checks hub key H.
//
// An Initiator and a Responder run one handshake each. Every step returns
// the frame to send, if any, and the Session once the handshake is done.
// Confirm frames come out of the handshake ready to send, so callers never
// build them.
//
// Concurrency: a Session allows one reader and many writers at the same
// time. Each direction holds its own mutex, so seal order equals sequence
// order. Frames must reach the socket in that order. Use SealTo to seal and
// enqueue under the same lock when several goroutines write. Initiator and
// Responder are not safe for concurrent use.
//
// Wiping is best effort. Go keeps copies inside crypto/mlkem, crypto/ecdh
// and crypto/aes values that this package cannot clear. It clears its own
// byte slices and drops references.
package seal
