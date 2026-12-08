package trust

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"tmuxde/internal/seal"
)

func TestNodeKeyStableAcrossRestarts(t *testing.T) {
	s, _ := newStore(t)
	k, err := s.NodeKey()
	if err != nil {
		t.Fatal(err)
	}
	pk := k.PublicKey().Bytes()
	if len(pk) != seal.PublicKeySize {
		t.Fatalf("public key has %d bytes, want %d", len(pk), seal.PublicKeySize)
	}
	again, err := reopen(t, s).NodeKey()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(again.PublicKey().Bytes(), pk) {
		t.Error("node key changed after a restart")
	}
	hub, err := s.HubKey()
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(hub.PublicKey().Bytes(), pk) {
		t.Error("hub key equals node key")
	}
	hubAgain, err := reopen(t, s).HubKey()
	if err != nil {
		t.Fatal(err)
	}
	if !hubAgain.PublicKey().Equal(hub.PublicKey()) {
		t.Error("hub key changed after a restart")
	}
}

// Many processes start at once. They all end up with one key.
func TestNodeKeyConcurrentCreate(t *testing.T) {
	s, _ := newStore(t)
	const n = 16
	keys := make([][]byte, n)
	errs := make([]error, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			k, err := reopen(t, s).NodeKey()
			errs[i] = err
			if err == nil {
				keys[i] = k.PublicKey().Bytes()
			}
		})
	}
	wg.Wait()
	for i := range n {
		if errs[i] != nil {
			t.Fatal(errs[i])
		}
		if !bytes.Equal(keys[i], keys[0]) {
			t.Fatalf("store %d got another key", i)
		}
	}
}

// A damaged or exposed key is an error. It is never replaced, since a new
// key would break every pin.
func TestKeyFileRefused(t *testing.T) {
	tests := []struct {
		name    string
		content string
		mode    os.FileMode
	}{
		{"group readable", "", 0o640},
		{"world readable", "", 0o604},
		{"not json", "nope", 0o600},
		{"short x25519", `{"x25519":"AAAA","mlkem":"` + b64(64) + `"}`, 0o600},
		{"short mlkem seed", `{"x25519":"` + b64(32) + `","mlkem":"AAAA"}`, 0o600},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, _ := newStore(t)
			path := filepath.Join(s.Dir(), NodeKeyFile)
			content := tt.content
			if content == "" {
				k, err := s.NodeKey()
				if err != nil {
					t.Fatal(err)
				}
				content = string(seal.MarshalPrivateKey(k))
			}
			if err := os.MkdirAll(s.Dir(), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(path, tt.mode); err != nil {
				t.Fatal(err)
			}
			if _, err := reopen(t, s).NodeKey(); err == nil {
				t.Fatal("NodeKey accepted the file")
			}
			got, err := os.ReadFile(path)
			if err != nil || string(got) != content {
				t.Errorf("key file changed: %q, %v", got, err)
			}
		})
	}
}

// A key file behind a symbolic link is refused and never replaced, also
// when the link points nowhere.
func TestKeyFileLinkRefused(t *testing.T) {
	for _, dangling := range []bool{false, true} {
		name := "link"
		if dangling {
			name = "dangling link"
		}
		t.Run(name, func(t *testing.T) {
			s, _ := newStore(t)
			k, err := s.NodeKey()
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(s.Dir(), NodeKeyFile)
			target := filepath.Join(t.TempDir(), NodeKeyFile)
			if err := os.WriteFile(target, seal.MarshalPrivateKey(k), 0o600); err != nil {
				t.Fatal(err)
			}
			if dangling {
				target = filepath.Join(t.TempDir(), "missing")
			}
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(target, path); err != nil {
				t.Fatal(err)
			}
			if _, err := reopen(t, s).NodeKey(); err == nil {
				t.Fatal("NodeKey followed the link")
			}
			if got, err := os.Readlink(path); err != nil || got != target {
				t.Fatalf("link replaced: %q, %v", got, err)
			}
			if _, err := os.Lstat(target); dangling && !os.IsNotExist(err) {
				t.Fatalf("link target created: %v", err)
			}
		})
	}
	t.Run("rotation", func(t *testing.T) {
		s, _ := newStore(t)
		k, err := s.HubKey()
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(s.Dir(), HubKeyFile)
		target := filepath.Join(t.TempDir(), HubKeyFile)
		if err := os.WriteFile(target, seal.MarshalPrivateKey(k), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, path); err != nil {
			t.Fatal(err)
		}
		if _, _, err := reopen(t, s).RotateHubKey(); err == nil {
			t.Fatal("rotation followed the link")
		}
		if got, err := os.Readlink(path); err != nil || got != target {
			t.Fatalf("link replaced: %q, %v", got, err)
		}
	})
}

func TestKeyFileReadOnlyAccepted(t *testing.T) {
	s, _ := newStore(t)
	k, err := s.NodeKey()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(s.Dir(), NodeKeyFile), 0o400); err != nil {
		t.Fatal(err)
	}
	again, err := reopen(t, s).NodeKey()
	if err != nil {
		t.Fatal(err)
	}
	if !again.PublicKey().Equal(k.PublicKey()) {
		t.Error("key changed")
	}
}

// Rotation swaps in a new hub key at mode 0600, reports the old one and
// leaves no backup behind. The node key stays.
func TestRotateHubKey(t *testing.T) {
	s, _ := newStore(t)
	node, err := s.NodeKey()
	if err != nil {
		t.Fatal(err)
	}
	first, err := s.HubKey()
	if err != nil {
		t.Fatal(err)
	}
	old, next, err := reopen(t, s).RotateHubKey()
	if err != nil {
		t.Fatal(err)
	}
	if old == nil || !old.Equal(first.PublicKey()) {
		t.Fatal("rotation did not report the old key")
	}
	if next.PublicKey().Equal(first.PublicKey()) {
		t.Fatal("rotation kept the old key")
	}
	loaded, err := reopen(t, s).HubKey()
	if err != nil {
		t.Fatal(err)
	}
	if !loaded.PublicKey().Equal(next.PublicKey()) {
		t.Fatal("hub key file does not hold the new key")
	}
	if info, err := os.Stat(filepath.Join(s.Dir(), HubKeyFile)); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("hub key mode: %v %v", info, err)
	}
	if _, err := os.Stat(filepath.Join(s.Dir(), HubKeyBackupFile)); !os.IsNotExist(err) {
		t.Fatalf("backup left behind: %v", err)
	}
	again, err := reopen(t, s).NodeKey()
	if err != nil || !again.PublicKey().Equal(node.PublicKey()) {
		t.Fatalf("node key changed: %v", err)
	}
}

// A missing key is created. A damaged or exposed one is replaced, and a
// backup left by a crashed rotation is cleaned up.
func TestRotateHubKeyRecovers(t *testing.T) {
	t.Run("missing", func(t *testing.T) {
		s, _ := newStore(t)
		old, next, err := s.RotateHubKey()
		if err != nil || old != nil || next == nil {
			t.Fatalf("old %v, next %v, err %v", old, next, err)
		}
	})
	for _, tt := range []struct {
		name    string
		content string
		mode    os.FileMode
	}{
		{"damaged", "nope", 0o600},
		{"world readable", "", 0o644},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s, _ := newStore(t)
			k, err := s.HubKey()
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(s.Dir(), HubKeyFile)
			if tt.content != "" {
				if err := os.WriteFile(path, []byte(tt.content), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.Chmod(path, tt.mode); err != nil {
				t.Fatal(err)
			}
			backup := filepath.Join(s.Dir(), HubKeyBackupFile)
			if err := os.WriteFile(backup, []byte("stale"), 0o600); err != nil {
				t.Fatal(err)
			}
			if _, err := reopen(t, s).HubKey(); err == nil {
				t.Fatal("HubKey accepted the file")
			}
			_, next, err := reopen(t, s).RotateHubKey()
			if err != nil {
				t.Fatal(err)
			}
			loaded, err := reopen(t, s).HubKey()
			if err != nil || !loaded.PublicKey().Equal(next.PublicKey()) || loaded.PublicKey().Equal(k.PublicKey()) {
				t.Fatalf("hub key after rotation: %v", err)
			}
			if _, err := os.Stat(backup); !os.IsNotExist(err) {
				t.Fatalf("backup left behind: %v", err)
			}
		})
	}
}

// b64 is n zero bytes in standard base64.
func b64(n int) string {
	return base64.StdEncoding.EncodeToString(make([]byte, n))
}
