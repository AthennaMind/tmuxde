// Package trust keeps the end to end trust state of one node or hub in its
// config dir: the node key, the hub key, paired devices and pairing codes.
//
// Every change runs under one flock on the lock file and lands through an
// atomic rename, as machines.json does. So the CLI and a running node can
// share the directory. Readers take no lock. They see the old file or the
// new one, never a mix. Files have mode 0600. A directory the store creates
// has mode 0700.
//
// Reads follow no symbolic link. The store refuses a trust file that is
// not a regular file, not owned by the effective user or writable by group
// or others, since such a file may hold a device or key someone else put
// there. Key files must not grant group or others any access at all.
package trust

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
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
	dir    string
	now    func() time.Time
	logger *slog.Logger

	mu      sync.Mutex
	devices devicesCache
}

// Option configures a Store.
type Option func(*Store)

// WithLogger sets the logger for warnings. The default discards them.
func WithLogger(l *slog.Logger) Option {
	return func(s *Store) {
		if l != nil {
			s.logger = l
		}
	}
}

// New returns the store for dir. dir must be absolute. Nothing is created
// until a method needs it. An existing dir that others could change gets a
// warning, not an error, since other state such as machines.json lives
// there too. The trust files in it are still checked on every read.
func New(dir string, opts ...Option) (*Store, error) {
	if dir == "" || !filepath.IsAbs(dir) {
		return nil, fmt.Errorf("trust: config dir %q must be an absolute path", dir)
	}
	s := &Store{dir: filepath.Clean(dir), now: time.Now, logger: slog.New(slog.DiscardHandler)}
	for _, opt := range opts {
		opt(s)
	}
	if err := checkDir(s.dir); err != nil {
		s.logger.Warn("config dir may be changed by other users", "dir", s.dir, "error", err)
	}
	return s, nil
}

// checkDir reports an existing dir that is not owned by the effective user
// or that group or others may write. A missing dir is fine: the store
// creates it with mode 0700.
func checkDir(dir string) error {
	info, err := os.Stat(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if uid, ok := fileOwner(info); ok && uid != os.Geteuid() {
		return fmt.Errorf("trust: %s is owned by user %d, not %d", dir, uid, os.Geteuid())
	}
	if perm := info.Mode().Perm(); perm&0o022 != 0 {
		return fmt.Errorf("trust: %s has mode %#o, group or others may write", dir, perm)
	}
	return nil
}

// fileOwner returns the user ID that owns a file.
func fileOwner(info fs.FileInfo) (int, bool) {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, false
	}
	return int(st.Uid), true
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
	lock, err := os.OpenFile(s.path(LockFile), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0o600)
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

// readFile reads a trust file of at most maxFileSize bytes. It refuses
// what openTrusted refuses.
func readFile(path string) ([]byte, error) {
	f, _, err := openTrusted(path, 0o022)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return readOpen(f, path)
}

// openNoFollow opens path read only. A symbolic link is an error, never
// a missing file, so a link is never replaced as if nothing were there.
func openNoFollow(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err == nil || errors.Is(err, fs.ErrNotExist) {
		return f, err
	}
	// Systems differ in the error for a link: ELOOP, EMLINK or EFTYPE.
	if info, lerr := os.Lstat(path); lerr == nil && info.Mode()&fs.ModeSymlink != 0 {
		return nil, fmt.Errorf("trust: %s must not be a symbolic link", path)
	}
	return nil, err
}

// openTrusted opens a trust file and checks it. It refuses a symbolic
// link, a file that is not regular or not owned by the effective user,
// and a file with any permission bit in deny. It returns the file and its
// stat.
func openTrusted(path string, deny fs.FileMode) (*os.File, fs.FileInfo, error) {
	f, err := openNoFollow(path)
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err == nil {
		err = checkFile(path, info, deny)
	}
	if err != nil {
		f.Close()
		return nil, nil, err
	}
	return f, info, nil
}

// checkFile checks the stat of an open trust file as openTrusted does.
func checkFile(path string, info fs.FileInfo, deny fs.FileMode) error {
	if !info.Mode().IsRegular() {
		return fmt.Errorf("trust: %s must be a regular file", path)
	}
	if uid, ok := fileOwner(info); ok && uid != os.Geteuid() {
		return fmt.Errorf("trust: %s must be owned by user %d, not %d", path, os.Geteuid(), uid)
	}
	if perm := info.Mode().Perm(); perm&deny != 0 {
		return fmt.Errorf("trust: %s has mode %#o, run chmod 600 on it", path, perm)
	}
	return nil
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
