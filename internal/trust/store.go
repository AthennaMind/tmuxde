// Package trust keeps the end to end trust state of one node or hub in its
// config dir: the node key, the hub key, paired devices and pairing codes.
//
// Every change runs under one flock on the lock file and lands through an
// atomic rename, as machines.json does. So the CLI and a running node can
// share the directory. Readers take no lock. They see the old file or the
// new one, never a mix. Files have mode 0600. A directory the store creates
// has mode 0700.
package trust

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

// File names inside the config dir.
const (
	NodeKeyFile = "node-key"
	HubKeyFile  = "hub-key"
	// HubKeyBackupFile holds the old hub key while RotateHubKey swaps it.
	HubKeyBackupFile = "hub-key.old"
	DevicesFile      = "devices.json"
	PairingFile      = "pairing.json"
	LockFile         = "trust.lock"
)

// Names lists every file the store owns. File guards must deny them all.
func Names() []string {
	return []string{NodeKeyFile, HubKeyFile, HubKeyBackupFile, DevicesFile, PairingFile, LockFile}
}

// maxFileSize bounds every trust file read. Real files are far smaller.
const maxFileSize = 4 << 20

// Store is the trust state in one config dir. A Store is safe for
// concurrent use. Several stores and processes may share one directory.
type Store struct {
	dir string
	now func() time.Time

	mu      sync.Mutex
	devices devicesCache
}

// New returns the store for dir. dir must be absolute. Nothing is read or
// created until a method needs it.
func New(dir string) (*Store, error) {
	if dir == "" || !filepath.IsAbs(dir) {
		return nil, fmt.Errorf("trust: config dir %q must be an absolute path", dir)
	}
	return &Store{dir: filepath.Clean(dir), now: time.Now}, nil
}

// Dir returns the config dir.
func (s *Store) Dir() string { return s.dir }

func (s *Store) path(name string) string { return filepath.Join(s.dir, name) }

// locked runs fn while it holds the exclusive lock on the lock file. It
// creates the directory with mode 0700 when it is missing. An existing
// directory keeps its mode.
func (s *Store) locked(fn func() error) error {
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return err
	}
	lock, err := os.OpenFile(s.path(LockFile), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer func() { _ = syscall.Flock(int(lock.Fd()), syscall.LOCK_UN) }()
	return fn()
}

// write replaces name atomically with data at mode 0600. The caller holds
// the lock.
func (s *Store) write(name string, data []byte) error {
	f, err := os.CreateTemp(s.dir, "."+name+"-*")
	if err != nil {
		return err
	}
	// After the rename this finds nothing to remove.
	defer os.Remove(f.Name())
	err = f.Chmod(0o600)
	if err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := os.Rename(f.Name(), s.path(name)); err != nil {
		return err
	}
	return syncDir(s.dir)
}

// writeJSON encodes v and writes it as name.
func (s *Store) writeJSON(name string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return s.write(name, append(b, '\n'))
}

// syncDir makes a finished rename durable.
func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	err = d.Sync()
	if closeErr := d.Close(); err == nil {
		err = closeErr
	}
	// Some file systems cannot sync a directory. The rename still happened.
	if errors.Is(err, syscall.EINVAL) || errors.Is(err, syscall.ENOTSUP) {
		return nil
	}
	return err
}

// readJSON decodes name into v. A missing file leaves v untouched and
// reports false.
func (s *Store) readJSON(name string, v any) (bool, error) {
	b, err := readFile(s.path(name))
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err := json.Unmarshal(b, v); err != nil {
		return true, fmt.Errorf("trust: %s: %w", name, err)
	}
	return true, nil
}

// readFile reads a regular file of at most maxFileSize bytes.
func readFile(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return readOpen(f, path)
}

// readOpen reads an open file of at most maxFileSize bytes.
func readOpen(f *os.File, path string) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(f, maxFileSize+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxFileSize {
		return nil, fmt.Errorf("trust: %s is larger than %d bytes", filepath.Base(path), maxFileSize)
	}
	return b, nil
}
