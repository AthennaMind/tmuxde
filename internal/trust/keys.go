package trust

import (
	"errors"
	"fmt"
	"io/fs"
	"os"

	"tmuxde/internal/seal"
)

// NodeKey returns the node key A and creates it on first use. It stays the
// same across restarts. Devices pin its public key.
func (s *Store) NodeKey() (*seal.PrivateKey, error) { return s.key(NodeKeyFile) }

// HubKey returns the hub key H and creates it on first use. Agents pin its
// public key.
func (s *Store) HubKey() (*seal.PrivateKey, error) { return s.key(HubKeyFile) }

// RotateHubKey replaces the hub key H with a new one and returns it. old is
// the public half of the key it replaced, or nil when there was no valid
// key. Every agent credential pins the old key, so each agent needs a new
// credential. A running server keeps the key it loaded at start.
//
// It runs under the lock. The old file is first copied to HubKeyBackupFile
// with mode 0600. Then the new key replaces hub-key by an atomic rename.
// The backup is removed once that rename is durable. A crash in between
// leaves the backup, and the next rotation replaces it. A damaged or
// exposed key file is replaced too, since rotation is how to recover it.
func (s *Store) RotateHubKey() (old *seal.PublicKey, key *seal.PrivateKey, err error) {
	err = s.locked(func() error {
		path := s.path(HubKeyFile)
		prev, err := readFile(path)
		switch {
		case err == nil:
			defer clear(prev)
			if k, err := seal.ParsePrivateKey(prev); err == nil {
				old = k.PublicKey()
			}
			if err := s.write(HubKeyBackupFile, prev); err != nil {
				return fmt.Errorf("trust: back up %s: %w", path, err)
			}
		case errors.Is(err, fs.ErrNotExist):
		default:
			return err
		}
		next, err := seal.GenerateKey()
		if err != nil {
			return err
		}
		b := seal.MarshalPrivateKey(next)
		defer clear(b)
		if err := s.write(HubKeyFile, b); err != nil {
			return err
		}
		key = next
		if err := os.Remove(s.path(HubKeyBackupFile)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return syncDir(s.dir)
	})
	if err != nil {
		return nil, nil, err
	}
	return old, key, nil
}

// key loads name, or creates it under the lock when it is missing. A file
// that exists but cannot be read is an error and is never replaced, since
// a new key breaks every pin.
func (s *Store) key(name string) (*seal.PrivateKey, error) {
	k, err := s.loadKey(name)
	if !errors.Is(err, fs.ErrNotExist) {
		return k, err
	}
	err = s.locked(func() error {
		var lerr error
		// Another process may have made it while this one waited.
		if k, lerr = s.loadKey(name); !errors.Is(lerr, fs.ErrNotExist) {
			return lerr
		}
		if k, lerr = seal.GenerateKey(); lerr != nil {
			return lerr
		}
		b := seal.MarshalPrivateKey(k)
		defer clear(b)
		return s.write(name, b)
	})
	if err != nil {
		return nil, err
	}
	return k, nil
}

// loadKey reads a key file. Like the agent token file it must be a regular
// file that only its owner can read.
func (s *Store) loadKey(name string) (*seal.PrivateKey, error) {
	path := s.path(name)
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("trust: %s must be a regular file with mode 0600 or 0400", path)
	}
	b, err := readOpen(f, path)
	if err != nil {
		return nil, err
	}
	defer clear(b)
	k, err := seal.ParsePrivateKey(b)
	if err != nil {
		return nil, fmt.Errorf("trust: %s: %w", path, err)
	}
	return k, nil
}
