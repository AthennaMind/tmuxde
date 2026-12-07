// Package auth compares tokens in constant time.
//
// A browser proves AUTH_TOKEN with the hub handshake on channel H, and the
// ws layer verifies the confirm. Failed attempts are not counted per
// address: an address says little behind NAT or a proxy. The token itself
// must be long and random, see internal/config.
package auth

import (
	"crypto/sha256"
	"crypto/subtle"
)

// TokenEqual reports whether provided equals expected. Both sides are
// hashed with SHA-256 first. The digests always have the same length, so
// the compare runs in constant time and a length difference does not leak.
// Two empty strings are equal. Callers refuse an empty expected token
// before they get here.
func TokenEqual(provided, expected string) bool {
	p := sha256.Sum256([]byte(provided))
	e := sha256.Sum256([]byte(expected))
	return subtle.ConstantTimeCompare(p[:], e[:]) == 1
}
