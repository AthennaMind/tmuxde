package seal

import (
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"errors"
	"fmt"
	"strings"
)

// Pairing code layout: ID(4) ‖ secret(26) in RFC 4648 base32, uppercase,
// no padding.
const (
	// PairCodeIDLength is the public code ID length in characters.
	PairCodeIDLength = 4
	// PairSecretSize is the secret size in bytes, 128 bits.
	PairSecretSize  = 16
	pairSecretChars = 26
	pairCodeChars   = PairCodeIDLength + pairSecretChars
	pairGroup       = 5
	base32Alphabet  = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
)

var pairEncoding = base32.StdEncoding.WithPadding(base32.NoPadding)

// ErrPairCode reports a pairing code that does not parse.
var ErrPairCode = errors.New("seal: invalid pairing code")

// PairCode is a pairing code: a public 4 character ID and a 128 bit
// secret. Store only ID and PSK on the node. String hides the secret; Text
// shows the full code.
type PairCode struct {
	id     string
	secret [PairSecretSize]byte
}

// GeneratePairCode makes a random pairing code.
func GeneratePairCode() (PairCode, error) {
	var b [3]byte
	if _, err := rand.Read(b[:]); err != nil {
		return PairCode{}, err
	}
	v := uint32(b[0])<<16 | uint32(b[1])<<8 | uint32(b[2])
	id := make([]byte, PairCodeIDLength)
	for i := range id {
		id[i] = base32Alphabet[(v>>(5*(PairCodeIDLength-1-i)))&31]
	}
	c := PairCode{id: string(id)}
	if _, err := rand.Read(c.secret[:]); err != nil {
		return PairCode{}, err
	}
	return c, nil
}

// ParsePairCode parses a code typed by a user. It accepts lowercase,
// spaces and hyphens. The secret's 2 trailing bits must be 0.
func ParsePairCode(text string) (PairCode, error) {
	var b strings.Builder
	for _, r := range text {
		switch {
		case r == ' ' || r == '-':
		case r >= 'a' && r <= 'z':
			b.WriteRune(r - 'a' + 'A')
		default:
			b.WriteRune(r)
		}
	}
	norm := b.String()
	if len(norm) != pairCodeChars {
		return PairCode{}, fmt.Errorf("%w: want %d characters", ErrPairCode, pairCodeChars)
	}
	id, secretText := norm[:PairCodeIDLength], norm[PairCodeIDLength:]
	if !validCodeID(id) {
		return PairCode{}, fmt.Errorf("%w: ID is not base32", ErrPairCode)
	}
	secret, err := pairEncoding.DecodeString(secretText)
	if err != nil || len(secret) != PairSecretSize {
		return PairCode{}, fmt.Errorf("%w: secret is not base32", ErrPairCode)
	}
	defer clear(secret)
	if pairEncoding.EncodeToString(secret) != secretText {
		return PairCode{}, fmt.Errorf("%w: secret has trailing bits", ErrPairCode)
	}
	c := PairCode{id: id}
	copy(c.secret[:], secret)
	return c, nil
}

// validCodeID reports 4 uppercase base32 characters.
func validCodeID(id string) bool {
	if len(id) != PairCodeIDLength {
		return false
	}
	for i := range len(id) {
		if !strings.ContainsRune(base32Alphabet, rune(id[i])) {
			return false
		}
	}
	return true
}

// ID returns the public code ID. It travels in the pair hello.
func (c PairCode) ID() string { return c.id }

// Text returns the full code for display: 30 characters in six hyphen
// separated groups of five. It holds the secret.
func (c PairCode) Text() string {
	raw := c.id + pairEncoding.EncodeToString(c.secret[:])
	var b strings.Builder
	for i := 0; i < len(raw); i += pairGroup {
		if i > 0 {
			b.WriteByte('-')
		}
		b.WriteString(raw[i:min(i+pairGroup, len(raw))])
	}
	return b.String()
}

// PSK returns psk_pair = HKDF(ikm=secret, salt="tmuxde v2 pair psk",
// info=code ID, 32).
func (c PairCode) PSK() []byte { return pairPSK(c.id, c.secret[:]) }

func (c PairCode) String() string { return "seal.PairCode(" + c.id + ")" }

// GoString keeps %#v from printing the secret.
func (c PairCode) GoString() string { return c.String() }

func pairPSK(codeID string, secret []byte) []byte {
	psk, err := hkdf.Key(sha256.New, secret, []byte(saltPairPSK), codeID, secretSize)
	if err != nil {
		panic("seal: pair psk: " + err.Error())
	}
	return psk
}

// HubPSK returns psk_hub = HKDF(ikm=UTF8(AUTH_TOKEN), salt="tmuxde v2 hub
// psk", info="", 32).
func HubPSK(authToken string) ([]byte, error) {
	if authToken == "" {
		return nil, errors.New("seal: empty auth token")
	}
	return hkdf.Key(sha256.New, []byte(authToken), []byte(saltHubPSK), "", secretSize)
}
