package main

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"tmuxde/internal/trust"
)

// runCLI runs one command line and returns its exit code and output.
func runCLI(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := run(args, &stdout, &stderr)
	return code, stdout.String(), stderr.String()
}

// configDir points TMUXDE_CONFIG_DIR at a fresh missing directory.
func configDir(t *testing.T) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "config")
	t.Setenv("TMUXDE_CONFIG_DIR", dir)
	return dir
}

// serverDir points TMUXDE_CONFIG_DIR at a fresh server config dir: one
// with a hub key, as tmuxde serve leaves it.
func serverDir(t *testing.T) string {
	t.Helper()
	dir := configDir(t)
	makeHubKey(t, dir)
	return dir
}

func makeHubKey(t *testing.T, dir string) {
	t.Helper()
	store, err := trust.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.HubKey(); err != nil {
		t.Fatal(err)
	}
}

var pairOutput = regexp.MustCompile(`^Code:        ([A-Z2-7]{5}(?:-[A-Z2-7]{5}){5})
Expires:     \d{4}-\d\d-\d\d \d\d:\d\d:\d\d \S+, in 10 minutes
Fingerprint: ((?:[0-9a-f]{4} ){7}[0-9a-f]{4})
$`)

func TestPair(t *testing.T) {
	dir := serverDir(t)
	code, stdout, stderr := runCLI(t, "pair")
	if code != 0 || stderr != "" {
		t.Fatalf("exit %d, stderr %q", code, stderr)
	}
	m := pairOutput.FindStringSubmatch(stdout)
	if m == nil {
		t.Fatalf("output does not match:\n%s", stdout)
	}
	store, err := trust.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	key, err := store.NodeKey()
	if err != nil {
		t.Fatal(err)
	}
	if want := key.PublicKey().DisplayFingerprint(); m[2] != want {
		t.Errorf("fingerprint %q, want the node key %q", m[2], want)
	}
	id := strings.ReplaceAll(m[1], "-", "")[:4]
	p, err := store.LookupPairing(id)
	if err != nil {
		t.Fatalf("printed code is not stored: %v", err)
	}
	if p.Creator != "cli" {
		t.Errorf("creator %q, want cli", p.Creator)
	}

	// A second code keeps the node key.
	code, again, _ := runCLI(t, "pair")
	if code != 0 {
		t.Fatalf("second pair exit %d", code)
	}
	m2 := pairOutput.FindStringSubmatch(again)
	if m2 == nil || m2[2] != m[2] || m2[1] == m[1] {
		t.Errorf("second pair:\n%s\nfirst:\n%s", again, stdout)
	}
}

func TestPairUsage(t *testing.T) {
	configDir(t)
	code, stdout, stderr := runCLI(t, "pair", "extra")
	if code != 2 || stdout != "" || !strings.Contains(stderr, `unexpected argument "extra"`) {
		t.Errorf("extra argument: exit %d, stdout %q, stderr %q", code, stdout, stderr)
	}
	code, _, stderr = runCLI(t, "pair", "-h")
	if code != 0 || !strings.HasPrefix(stderr, "Usage: tmuxde pair") {
		t.Errorf("-h: exit %d, stderr %q", code, stderr)
	}
	code, stdout, _ = runCLI(t, "help")
	if code != 0 || !strings.Contains(stdout, "\n  pair ") || !strings.Contains(stdout, "\n  devices ") {
		t.Errorf("help lacks pair and devices:\n%s", stdout)
	}
}

func TestPairRefusesRelativeConfigDir(t *testing.T) {
	t.Setenv("TMUXDE_CONFIG_DIR", "relative/config")
	code, stdout, stderr := runCLI(t, "pair")
	if code != 1 || stdout != "" || stderr != "TMUXDE_CONFIG_DIR must be an absolute path\n" {
		t.Errorf("exit %d, stdout %q, stderr %q", code, stdout, stderr)
	}
}

func TestPairDefaultConfigDir(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("TMUXDE_CONFIG_DIR", "")
	makeHubKey(t, filepath.Join(home, ".config", "tmuxde"))
	if code, _, stderr := runCLI(t, "pair"); code != 0 {
		t.Fatalf("exit %d, stderr %q", code, stderr)
	}
	if _, err := os.Stat(filepath.Join(home, ".config", "tmuxde", trust.NodeKeyFile)); err != nil {
		t.Errorf("node key not in the default config dir: %v", err)
	}
}

func TestPairRateLimit(t *testing.T) {
	serverDir(t)
	for i := range trust.MaxActiveCodes {
		if code, _, stderr := runCLI(t, "pair"); code != 0 {
			t.Fatalf("pair %d: exit %d, stderr %q", i, code, stderr)
		}
	}
	code, stdout, stderr := runCLI(t, "pair")
	if code != 1 || stdout != "" || !strings.Contains(stderr, "Too many pairing codes") {
		t.Errorf("exit %d, stdout %q, stderr %q", code, stdout, stderr)
	}
}

// Devices pair with the server only. pair and devices refuse a config dir
// without a hub key and leave it as it was. That is an agent's config dir,
// or a server's before tmuxde serve started once. The refusal names the
// dir and what to do.
func TestPairAndDevicesNeedServer(t *testing.T) {
	for _, args := range [][]string{
		{"pair"},
		{"devices", "list"},
		{"devices", "rename", "00112233445566778899aabbccddeeff", "Phone"},
		{"devices", "revoke", "00112233445566778899aabbccddeeff"},
	} {
		for _, agent := range []bool{true, false} {
			dir := configDir(t)
			want := map[string]bool{}
			if agent {
				// An agent's config dir holds its node key.
				store, err := trust.New(dir)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := store.NodeKey(); err != nil {
					t.Fatal(err)
				}
				want = map[string]bool{trust.NodeKeyFile: true, trust.LockFile: true}
			}
			code, stdout, stderr := runCLI(t, args...)
			if code != 1 || stdout != "" || stderr != notServer(dir)+"\n" {
				t.Errorf("%v, agent %v: exit %d, stdout %q, stderr %q", args, agent, code, stdout, stderr)
			}
			entries, err := os.ReadDir(dir)
			if err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
			for _, e := range entries {
				if !want[e.Name()] {
					t.Errorf("%v, agent %v: made %s", args, agent, e.Name())
				}
			}
		}
	}
	refusal := notServer("/srv/tmuxde")
	for _, part := range []string{"No hub key in /srv/tmuxde.", "Run this on the server host", "after tmuxde serve started once"} {
		if !strings.Contains(refusal, part) {
			t.Fatalf("refusal %q lacks %q", refusal, part)
		}
	}
}
