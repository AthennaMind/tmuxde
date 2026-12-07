package trust

import (
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync"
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
