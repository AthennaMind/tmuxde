package trust

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"slices"
	"time"

	"tmuxde/internal/seal"
)

// Pairing is one stored pairing code. PSK is psk_pair. The raw secret is
// never stored.
type Pairing struct {
	CodeID   string    `json:"codeId"`
	PSK      []byte    `json:"psk"`
	Created  time.Time `json:"created"`
	Expires  time.Time `json:"expires"`
	Creator  string    `json:"creator"`
	Attempts int       `json:"attempts"`
}

// Code is a new pairing code. Text holds the only copy of the secret.
type Code struct {
	// Text is the code grouped for display.
	Text    string
	ID      string
	Expires time.Time
}

// pairingFile is the layout of pairing.json.
type pairingFile struct {
	Codes   []Pairing `json:"codes"`
	Created window    `json:"created"`
}

// window counts events in a fixed time window.
type window struct {
	Start time.Time `json:"start"`
	Count int       `json:"count"`
}

// full reports whether the window holds limit events at now.
func (w window) full(now time.Time, limit int) bool {
	return now.Before(w.Start.Add(RateWindow)) && !now.Before(w.Start) && w.Count >= limit
}

// add counts one event, starting a new window when the old one ended.
func (w *window) add(now time.Time) {
	if !now.Before(w.Start.Add(RateWindow)) || now.Before(w.Start) {
		*w = window{Start: now}
	}
	w.Count++
}

const (
	// PairingTTL is how long a pairing code lives.
	PairingTTL = 10 * time.Minute
	// MaxAttempts is how many failed attempts burn a code.
	MaxAttempts = 5
	// MaxActiveCodes bounds the live codes of one node. Creators other
	// than CLICreator leave the last one free.
	MaxActiveCodes = 10
	// RateWindow is the window of the code creation limit.
	RateWindow = 10 * time.Minute
	// MaxCreated bounds new codes per node in one window. With MaxAttempts
	// it bounds failed attempts too, so no node-wide failure limit exists.
	// Such a limit would let anyone who can send pair hellos block every
	// live code. Creators other than CLICreator leave the last one free.
	MaxCreated = 20
	// CLICreator marks codes made by tmuxde pair. Paired devices make codes
	// and invites too. They may never take the last live code slot or the
	// last code of the window, so tmuxde pair always works on the host.
	CLICreator = "cli"
	// codeIDTries bounds the draws for a code ID that is not in use.
	codeIDTries = 16
)

var (
	// ErrBadCode means the code is unknown, expired, burned or used.
	ErrBadCode = errors.New("trust: unknown, expired or used pairing code")
	// ErrBusy means the node holds MaxActiveCodes live codes or made
	// MaxCreated codes in the current window, one less of each for a
	// creator other than CLICreator. Try again later.
	ErrBusy = errors.New("trust: too many pairing codes, try again later")
)

// readPairing reads pairing.json. A missing file is empty.
func (s *Store) readPairing() (pairingFile, error) {
	var file pairingFile
	_, err := s.readJSON(PairingFile, &file)
	return file, err
}

// editPairing runs edit on a fresh read under the lock. Expired codes are
// dropped first. The file is written when edit reports a change or codes
// expired.
func (s *Store) editPairing(edit func(file *pairingFile, now time.Time) (bool, error)) error {
	return s.locked(func() error {
		file, err := s.readPairing()
		if err != nil {
			return err
		}
		now := s.now().UTC()
		pruned := prune(&file, now)
		changed, err := edit(&file, now)
		if (changed || pruned > 0) && (err == nil || errors.Is(err, ErrBadCode)) {
			if file.Codes == nil {
				file.Codes = []Pairing{}
			}
			if werr := s.writeJSON(PairingFile, file); werr != nil {
				return werr
			}
		}
		return err
	})
}

// full reports whether creator may add no code now. Creators other than
// CLICreator stop one live code and one window code short of the limits.
func (f *pairingFile) full(creator string, now time.Time) bool {
	codes, created := MaxActiveCodes, MaxCreated
	if creator != CLICreator {
		codes--
		created--
	}
	return len(f.Codes) >= codes || f.Created.full(now, created)
}

// prune drops expired codes and returns how many.
func prune(file *pairingFile, now time.Time) int {
	before := len(file.Codes)
	file.Codes = slices.DeleteFunc(file.Codes, func(p Pairing) bool { return !now.Before(p.Expires) })
	return before - len(file.Codes)
}

// CreatePairing makes a new code for creator, such as CLICreator. It fails
// with ErrBusy when the node has MaxActiveCodes live codes or made
// MaxCreated codes in the current window. A creator other than CLICreator
// gets ErrBusy one code earlier for each.
func (s *Store) CreatePairing(creator string) (Code, error) {
	if creator == "" || !validBy(creator) {
		return Code{}, fmt.Errorf("trust: creator must be 1 to %d bytes without control characters", maxByLen)
	}
	var code Code
	err := s.editPairing(func(file *pairingFile, now time.Time) (bool, error) {
		if file.full(creator, now) {
			return false, ErrBusy
		}
		for range codeIDTries {
			pc, err := seal.GeneratePairCode()
			if err != nil {
				return false, err
			}
			id := pc.ID()
			if slices.ContainsFunc(file.Codes, func(p Pairing) bool { return p.CodeID == id }) {
				continue
			}
			p := Pairing{
				CodeID:  id,
				PSK:     pc.PSK(),
				Created: now.Truncate(time.Second),
				Expires: now.Add(PairingTTL).Truncate(time.Second),
				Creator: creator,
			}
			file.Codes = append(file.Codes, p)
			file.Created.add(now)
			code = Code{Text: pc.Text(), ID: id, Expires: p.Expires}
			return true, nil
		}
		return false, errors.New("trust: no free pairing code ID")
	})
	return code, err
}

// LookupPairing returns the live code with codeID for a pair hello. It
// takes no lock. ErrBadCode means the code is unknown, expired or out of
// attempts.
func (s *Store) LookupPairing(codeID string) (Pairing, error) {
	file, err := s.readPairing()
	if err != nil {
		return Pairing{}, err
	}
	now := s.now().UTC()
	i := slices.IndexFunc(file.Codes, func(p Pairing) bool { return p.CodeID == codeID })
	if i < 0 {
		return Pairing{}, ErrBadCode
	}
	p := file.Codes[i]
	if !now.Before(p.Expires) || p.Attempts >= MaxAttempts {
		return Pairing{}, ErrBadCode
	}
	return p, nil
}

// FailPairing records a pair hello on a live code without a valid confirm.
// The code burns at MaxAttempts failures, and burned reports that. An
// unknown codeID changes nothing, so it writes nothing. The responder only
// calls it for codes that were live at the hello.
func (s *Store) FailPairing(codeID string) (burned bool, err error) {
	err = s.editPairing(func(file *pairingFile, _ time.Time) (bool, error) {
		i := slices.IndexFunc(file.Codes, func(p Pairing) bool { return p.CodeID == codeID })
		if i < 0 {
			return false, nil
		}
		file.Codes[i].Attempts++
		if file.Codes[i].Attempts >= MaxAttempts {
			file.Codes = slices.Delete(file.Codes, i, i+1)
			burned = true
		}
		return true, nil
	})
	return burned, err
}

// BurnPairing removes a code after a pairing succeeded. It fails with
// ErrBadCode when the code is gone, expired or out of attempts, so each
// code pairs one device at most. Call it before the device is stored.
func (s *Store) BurnPairing(codeID string) error {
	return s.editPairing(func(file *pairingFile, now time.Time) (bool, error) {
		i := slices.IndexFunc(file.Codes, func(p Pairing) bool { return p.CodeID == codeID })
		if i < 0 {
			return false, ErrBadCode
		}
		spent := file.Codes[i].Attempts >= MaxAttempts
		file.Codes = slices.Delete(file.Codes, i, i+1)
		if spent {
			return true, ErrBadCode
		}
		return true, nil
	})
}

// PrunePairings drops expired codes and returns how many it dropped.
func (s *Store) PrunePairings() (int, error) {
	if _, err := os.Stat(s.path(PairingFile)); errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	var pruned int
	err := s.locked(func() error {
		file, err := s.readPairing()
		if err != nil {
			return err
		}
		pruned = prune(&file, s.now().UTC())
		if pruned == 0 {
			return nil
		}
		return s.writeJSON(PairingFile, file)
	})
	return pruned, err
}
