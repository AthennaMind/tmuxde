package trust

import (
	"bytes"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"tmuxde/internal/seal"
)

// clock is a settable time source for tests.
type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *clock) advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// newStore returns a store in a fresh missing directory with a fixed clock.
func newStore(t *testing.T) (*Store, *clock) {
	t.Helper()
	s, err := New(filepath.Join(t.TempDir(), "config"))
	if err != nil {
		t.Fatal(err)
	}
	c := &clock{t: time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)}
	s.now = c.now
	return s, c
}

// reopen returns a second store on the same directory, as a restart or a
// CLI process would see it.
func reopen(t *testing.T, s *Store) *Store {
	t.Helper()
	o, err := New(s.Dir())
	if err != nil {
		t.Fatal(err)
	}
	o.now = s.now
	return o
}

// publicKey makes a fresh device key D.
func publicKey(t *testing.T) *seal.PublicKey {
	t.Helper()
	k, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	return k.PublicKey()
}

func TestNewRefusesRelativeDir(t *testing.T) {
	for _, dir := range []string{"", "config", "./config"} {
		if _, err := New(dir); err == nil {
			t.Errorf("New(%q) accepted it", dir)
		}
	}
}

func TestFileModes(t *testing.T) {
	s, _ := newStore(t)
	if _, err := s.NodeKey(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.HubKey(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AddDevice(publicKey(t), "Laptop", "test"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreatePairing("cli"); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(s.Dir())
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != 0o700 {
		t.Errorf("dir mode = %o, want 700", got)
	}
	// The hub key backup exists only while a rotation runs.
	names := slices.DeleteFunc(Names(), func(name string) bool { return name == HubKeyBackupFile })
	for _, name := range names {
		info, err := os.Stat(filepath.Join(s.Dir(), name))
		if err != nil {
			t.Fatal(err)
		}
		if got := info.Mode().Perm(); got != 0o600 {
			t.Errorf("%s mode = %o, want 600", name, got)
		}
	}
	entries, err := os.ReadDir(s.Dir())
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != len(names) {
		t.Errorf("dir holds %d entries, want %d: temp files left behind?", len(entries), len(names))
	}
}

// An existing config dir keeps its mode. Other state lives there too.
func TestExistingDirKeepsMode(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	s, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.NodeKey(); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != 0o750 {
		t.Errorf("dir mode = %o, want 750", got)
	}
}

// A config dir that others may change gets a warning. The store still
// works, since other state lives there too.
func TestNewWarnsOnLooseDir(t *testing.T) {
	for _, tt := range []struct {
		name string
		mode os.FileMode
		warn bool
	}{
		{"private", 0o700, false},
		{"group readable", 0o750, false},
		{"group writable", 0o770, true},
		{"other writable", 0o703, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.Chmod(dir, tt.mode); err != nil {
				t.Fatal(err)
			}
			var buf bytes.Buffer
			s, err := New(dir, WithLogger(slog.New(slog.NewTextHandler(&buf, nil))))
			if err != nil {
				t.Fatal(err)
			}
			if got := strings.Contains(buf.String(), "level=WARN"); got != tt.warn {
				t.Fatalf("warned %v, want %v: %q", got, tt.warn, buf.String())
			}
			if _, err := s.NodeKey(); err != nil {
				t.Fatalf("store refused to work: %v", err)
			}
		})
	}
	t.Run("missing", func(t *testing.T) {
		var buf bytes.Buffer
		if _, err := New(filepath.Join(t.TempDir(), "config"), WithLogger(slog.New(slog.NewTextHandler(&buf, nil)))); err != nil {
			t.Fatal(err)
		}
		if buf.Len() != 0 {
			t.Fatalf("warned on a missing dir: %q", buf.String())
		}
	})
}

// devices.json and pairing.json that someone else could have written are
// refused, by reads and by writes. They stay as they are.
func TestTrustFilesRefused(t *testing.T) {
	for _, name := range []string{DevicesFile, PairingFile} {
		for _, tt := range []struct {
			name string
			mode os.FileMode
			link bool
		}{
			{"group writable", 0o620, false},
			{"other writable", 0o602, false},
			{"symbolic link", 0o600, true},
		} {
			t.Run(name+" "+tt.name, func(t *testing.T) {
				s, _ := newStore(t)
				if _, err := s.AddDevice(publicKey(t), "Laptop", "test"); err != nil {
					t.Fatal(err)
				}
				if _, err := s.CreatePairing(CLICreator); err != nil {
					t.Fatal(err)
				}
				path := filepath.Join(s.Dir(), name)
				if tt.link {
					target := filepath.Join(t.TempDir(), name)
					if err := os.Rename(path, target); err != nil {
						t.Fatal(err)
					}
					if err := os.Symlink(target, path); err != nil {
						t.Fatal(err)
					}
				}
				if err := os.Chmod(path, tt.mode); err != nil {
					t.Fatal(err)
				}
				before, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				var readErr, writeErr error
				if name == DevicesFile {
					_, readErr = reopen(t, s).Devices()
					_, writeErr = s.AddDevice(publicKey(t), "Other", "test")
				} else {
					_, readErr = reopen(t, s).LookupPairing("ABCD")
					_, writeErr = s.CreatePairing(CLICreator)
				}
				if readErr == nil || errors.Is(readErr, ErrBadCode) {
					t.Errorf("read error = %v, want a refusal", readErr)
				}
				if writeErr == nil {
					t.Error("write went through")
				}
				info, err := os.Lstat(path)
				if err != nil {
					t.Fatal(err)
				}
				if tt.link != (info.Mode()&fs.ModeSymlink != 0) {
					t.Error("file replaced")
				}
				if after, err := os.ReadFile(path); err != nil || !bytes.Equal(after, before) {
					t.Errorf("file changed: %v", err)
				}
			})
		}
	}
}

// A dangling link is refused, not read as a missing file.
func TestDanglingLinkRefused(t *testing.T) {
	s, _ := newStore(t)
	if err := os.MkdirAll(s.Dir(), 0o700); err != nil {
		t.Fatal(err)
	}
	missing := filepath.Join(t.TempDir(), "missing")
	if err := os.Symlink(missing, filepath.Join(s.Dir(), DevicesFile)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Devices(); err == nil || errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("Devices error = %v, want a refusal", err)
	}
}

// Files of another owner are refused. Tests cannot chown, so this checks
// the stat check itself.
func TestCheckFileOwner(t *testing.T) {
	path := filepath.Join(t.TempDir(), "f")
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := checkFile(path, info, 0o077); err != nil {
		t.Fatalf("own file refused: %v", err)
	}
	st := *info.Sys().(*syscall.Stat_t)
	st.Uid++
	if err := checkFile(path, statInfo{info, &st}, 0o077); err == nil || !strings.Contains(err.Error(), "owned by") {
		t.Fatalf("foreign file error = %v", err)
	}
	if err := checkDir(t.TempDir()); err != nil {
		t.Fatalf("own dir refused: %v", err)
	}
}

// statInfo is a FileInfo with another stat behind it.
type statInfo struct {
	fs.FileInfo
	st *syscall.Stat_t
}

func (i statInfo) Sys() any { return i.st }

// Reads never create the directory.
func TestReadsCreateNothing(t *testing.T) {
	s, _ := newStore(t)
	if list, err := s.Devices(); err != nil || len(list) != 0 {
		t.Fatalf("Devices = %v, %v", list, err)
	}
	if _, err := s.Device("00"); err != ErrUnknownDevice {
		t.Fatalf("Device error = %v", err)
	}
	if _, err := s.LookupPairing("ABCD"); err != ErrBadCode {
		t.Fatalf("LookupPairing error = %v", err)
	}
	if n, err := s.DeviceCount(); err != nil || n != 0 {
		t.Fatalf("DeviceCount = %d, %v", n, err)
	}
	if _, err := s.RevokeDevice("00"); err != ErrUnknownDevice {
		t.Fatalf("RevokeDevice error = %v", err)
	}
	if _, err := s.RenameDevice("00", "x"); err != ErrUnknownDevice {
		t.Fatalf("RenameDevice error = %v", err)
	}
	if n, err := s.PrunePairings(); err != nil || n != 0 {
		t.Fatalf("PrunePairings = %d, %v", n, err)
	}
	if ok, err := s.HasHubKey(); err != nil || ok {
		t.Fatalf("HasHubKey = %v, %v", ok, err)
	}
	if _, err := os.Stat(s.Dir()); !os.IsNotExist(err) {
		t.Errorf("dir exists after reads: %v", err)
	}
}

func TestReadFileLimit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "big")
	if err := os.WriteFile(path, make([]byte, maxFileSize+1), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readFile(path); err == nil {
		t.Error("readFile accepted a file over the limit")
	}
	if _, err := readFile(filepath.Join(t.TempDir(), "missing")); !os.IsNotExist(err) && err != fs.ErrNotExist {
		t.Errorf("missing file error = %v", err)
	}
}
