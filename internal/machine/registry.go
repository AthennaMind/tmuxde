// Package machine owns registered agents and their outbound connections.
package machine

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"tmuxde/internal/protocol"
	"tmuxde/internal/update"
)

// Record is persisted without plaintext credentials.
type Record struct {
	ID      string    `json:"id"`
	Name    string    `json:"name"`
	Hash    string    `json:"hash"`
	Created time.Time `json:"created"`
	Revoked bool      `json:"revoked"`
	// NodeKey is the node key A of the machine's agent, pk_A in standard
	// base64. The hub pins it on the first connect. Empty means no pin.
	NodeKey string `json:"nodeKey,omitempty"`
}

// Info is safe to expose to an authenticated browser.
type Info struct {
	Update      *update.Component `json:"update,omitempty"`
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Online      bool              `json:"online"`
	Hostname    string            `json:"hostname"`
	Platform    string            `json:"platform"`
	DefaultPath string            `json:"defaultPath"`
	Version     string            `json:"version"`
	Features    []string          `json:"features"`
}

func secret() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func tokenHash(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

// Records reads current state. Every admission reads again so revocations apply.
func Records(dir string) ([]Record, error) {
	b, err := os.ReadFile(filepath.Join(dir, registryFile))
	if errors.Is(err, os.ErrNotExist) {
		return []Record{}, nil
	}
	if err != nil {
		return nil, err
	}
	var records []Record
	if err := json.Unmarshal(b, &records); err != nil {
		return nil, err
	}
	return records, nil
}

// Registry files inside the config dir.
const (
	registryFile = "machines.json"
	registryLock = "machines.lock"
)

// editRecords runs edit on a fresh read of machines.json under the
// machines.lock flock. When edit reports a change, the result replaces
// machines.json by an atomic rename. The CLI and a running hub change the
// registry only through here.
func editRecords(dir string, edit func([]Record) ([]Record, bool, error)) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	lock, err := os.OpenFile(filepath.Join(dir, registryLock), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer func() { _ = syscall.Flock(int(lock.Fd()), syscall.LOCK_UN) }()
	records, err := Records(dir)
	if err != nil {
		return err
	}
	records, changed, err := edit(records)
	if err != nil || !changed {
		return err
	}
	b, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".machines-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(dir, registryFile))
}

// maxMachines bounds the enabled machines. Browsers learn the node key of
// each agent from node-key:listed, which carries at most this many.
const maxMachines = protocol.NodeKeysMax

// errTooManyMachines refuses add, and rotate of a revoked machine, past
// maxMachines enabled machines.
var errTooManyMachines = fmt.Errorf("at most %d machines can be enabled. Revoke one first", maxMachines)

// enabled counts the records that are not revoked.
func enabled(records []Record) int {
	n := 0
	for _, r := range records {
		if !r.Revoked {
			n++
		}
	}
	return n
}

// Edit applies one CLI change: add, rotate, revoke or forget-key. add and
// rotate return the new token. rotate also forgets the pinned node key,
// since a new credential may go to a new agent. forget-key only forgets
// the pin: the next agent that connects with the credential pins its key.
// A running hub ends a live link whose pin is gone within seconds, and
// that agent reconnects and pins its key again. add, and rotate of a
// revoked machine, refuse past maxMachines enabled machines.
func Edit(dir, operation, value string) (Record, string, error) {
	var result Record
	var token string
	err := editRecords(dir, func(records []Record) ([]Record, bool, error) {
		switch operation {
		case "add":
			value = strings.TrimSpace(value)
			if value == "" || len(value) > 128 {
				return nil, false, errors.New("machine name must contain 1 to 128 bytes")
			}
			if enabled(records) >= maxMachines {
				return nil, false, errTooManyMachines
			}
			token = secret()
			result = Record{
				ID:      secret()[:24],
				Name:    value,
				Hash:    tokenHash(token),
				Created: time.Now().UTC(),
			}
			return append(records, result), true, nil
		case "revoke", "rotate", "forget-key":
			i := slices.IndexFunc(records, func(r Record) bool { return r.ID == value })
			if i < 0 {
				return nil, false, errors.New("machine not found")
			}
			switch operation {
			case "revoke":
				records[i].Revoked = true
			case "rotate":
				if records[i].Revoked && enabled(records) >= maxMachines {
					return nil, false, errTooManyMachines
				}
				token = secret()
				records[i].Hash = tokenHash(token)
				records[i].Revoked = false
				records[i].NodeKey = ""
			default:
				records[i].NodeKey = ""
			}
			result = records[i]
			return records, true, nil
		}
		return nil, false, errors.New("unknown machine operation")
	})
	if err != nil {
		return Record{}, "", err
	}
	return result, token, nil
}

// Node key pin refusals.
var (
	errKeyInUse   = errors.New("node key in use by another machine")
	errKeyChanged = errors.New("node key differs from the pinned one")
	errNotCurrent = errors.New("machine credential changed or revoked")
)

// pinNodeKey checks key, the node key an agent of rec sent in canonical
// standard base64, under the registry lock. A record without a pin gets
// key as its pin. A pin that differs refuses the agent until tmuxde machine
// forget-key clears it. local is the key of the hub's own endpoint, empty
// without one. Neither it nor the pin of another enabled machine may be
// pinned, so no agent can pose as the server or as another machine. A
// revoked record is skipped: it never links again, and rotate, the one
// way back, clears its pin.
func pinNodeKey(dir string, rec Record, key, local string) error {
	return editRecords(dir, func(records []Record) ([]Record, bool, error) {
		i := slices.IndexFunc(records, func(r Record) bool {
			return r.ID == rec.ID && !r.Revoked && r.Hash == rec.Hash
		})
		if i < 0 {
			return nil, false, errNotCurrent
		}
		if pin := records[i].NodeKey; pin != "" && pin != key {
			return nil, false, errKeyChanged
		}
		if key == local {
			return nil, false, errKeyInUse
		}
		for j, r := range records {
			if j != i && !r.Revoked && r.NodeKey == key {
				return nil, false, errKeyInUse
			}
		}
		if records[i].NodeKey == key {
			return records, false, nil
		}
		records[i].NodeKey = key
		return records, true, nil
	})
}
