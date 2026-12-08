package trust

import (
	"bytes"
	"crypto/subtle"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"time"
)

// pskSize is the size of psk_pair in bytes.
const pskSize = 32

// codeIDPattern is a pairing code ID: four uppercase base32 characters.
var codeIDPattern = regexp.MustCompile(`^[A-Z2-7]{4}$`)

// ErrCodeInUse means a live code has the ID of an invite with another PSK.
var ErrCodeInUse = errors.New("trust: pairing code ID is in use")

// AddInvite stores a pairing code that a paired device made, such as one
// machine's share of an invite. The node gets only the code ID and
// psk_pair, never the secret. The code then works like one from
// CreatePairing: it lives PairingTTL, pairs one device and burns after
// MaxAttempts failures. It counts against MaxActiveCodes and MaxCreated,
// which give ErrBusy. Unless creator is CLICreator it leaves the last of
// each to tmuxde pair.
//
// Sending the same invite again returns the stored code unchanged, so a
// device may retry after a lost answer. A live code with the same ID and
// another PSK gives ErrCodeInUse.
func (s *Store) AddInvite(codeID string, psk []byte, creator string) (Pairing, error) {
	if !codeIDPattern.MatchString(codeID) {
		return Pairing{}, fmt.Errorf("trust: invite code ID %q is not 4 base32 characters", codeID)
	}
	if len(psk) != pskSize {
		return Pairing{}, fmt.Errorf("trust: invite PSK must be %d bytes", pskSize)
	}
	if creator == "" || !validBy(creator) {
		return Pairing{}, fmt.Errorf("trust: creator must be 1 to %d bytes without control characters", maxByLen)
	}
	var stored Pairing
	err := s.editPairing(func(file *pairingFile, now time.Time) (bool, error) {
		if i := slices.IndexFunc(file.Codes, func(p Pairing) bool { return p.CodeID == codeID }); i >= 0 {
			p := file.Codes[i]
			if p.Attempts >= MaxAttempts || subtle.ConstantTimeCompare(p.PSK, psk) != 1 {
				return false, ErrCodeInUse
			}
			stored = p
			return false, nil
		}
		if file.full(creator, now) {
			return false, ErrBusy
		}
		stored = Pairing{
			CodeID:  codeID,
			PSK:     bytes.Clone(psk),
			Created: now.Truncate(time.Second),
			Expires: now.Add(PairingTTL).Truncate(time.Second),
			Creator: creator,
		}
		file.Codes = append(file.Codes, stored)
		file.Created.add(now)
		return true, nil
	})
	if err != nil {
		return Pairing{}, err
	}
	stored.PSK = bytes.Clone(stored.PSK)
	return stored, nil
}
