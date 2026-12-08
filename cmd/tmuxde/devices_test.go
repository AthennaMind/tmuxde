package main

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// pairDevice stores a device directly, as a finished pairing would.
func pairDevice(t *testing.T, dir, name string) trust.Device {
	t.Helper()
	key, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	store, err := trust.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	d, err := store.AddDevice(key.PublicKey(), name, "code ABCD by cli")
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func TestDevicesList(t *testing.T) {
	dir := serverDir(t)
	code, stdout, stderr := runCLI(t, "devices", "list")
	if code != 0 || stdout != "" || !strings.Contains(stderr, "No paired devices") {
		t.Fatalf("empty list: exit %d, stdout %q, stderr %q", code, stdout, stderr)
	}
	a := pairDevice(t, dir, "Work laptop")
	b := pairDevice(t, dir, "Phone")
	code, stdout, stderr = runCLI(t, "devices", "list")
	if code != 0 || stderr != "" {
		t.Fatalf("exit %d, stderr %q", code, stderr)
	}
	want := ""
	for _, d := range []trust.Device{a, b} {
		want += fmt.Sprintf("%s\t%s\t%s\tcode ABCD by cli\n", d.ID, d.Added.UTC().Format(time.RFC3339), d.Name)
	}
	if stdout != want {
		t.Errorf("list:\n%s\nwant:\n%s", stdout, want)
	}
}

func TestDevicesRenameAndRevoke(t *testing.T) {
	dir := serverDir(t)
	a := pairDevice(t, dir, "Work laptop")
	b := pairDevice(t, dir, "Phone")

	// IDs are matched without case and outer spaces.
	code, stdout, stderr := runCLI(t, "devices", "rename", " "+strings.ToUpper(a.ID)+" ", "Old laptop")
	if code != 0 || stdout != "Renamed device "+a.ID+": Old laptop\n" || stderr != "" {
		t.Fatalf("rename: exit %d, stdout %q, stderr %q", code, stdout, stderr)
	}
	code, stdout, stderr = runCLI(t, "devices", "revoke", b.ID)
	if code != 0 || stdout != "Revoked device "+b.ID+": Phone\n" || stderr != "" {
		t.Fatalf("revoke: exit %d, stdout %q, stderr %q", code, stdout, stderr)
	}
	_, stdout, _ = runCLI(t, "devices", "list")
	if lines := strings.Split(strings.TrimSpace(stdout), "\n"); len(lines) != 1 ||
		!strings.HasPrefix(lines[0], a.ID+"\t") || !strings.Contains(lines[0], "\tOld laptop\t") {
		t.Fatalf("list after changes:\n%s", stdout)
	}

	for _, args := range [][]string{{"revoke", b.ID}, {"rename", b.ID, "x"}} {
		code, stdout, stderr = runCLI(t, append([]string{"devices"}, args...)...)
		if code != 1 || stdout != "" || !strings.Contains(stderr, "No paired device has ID "+b.ID) {
			t.Errorf("%v on a revoked device: exit %d, stdout %q, stderr %q", args, code, stdout, stderr)
		}
	}
	code, _, stderr = runCLI(t, "devices", "rename", a.ID, "   ")
	if code != 1 || !strings.Contains(stderr, "device name must be") {
		t.Errorf("empty name: exit %d, stderr %q", code, stderr)
	}
}

func TestDevicesUsage(t *testing.T) {
	configDir(t)
	for _, args := range [][]string{
		{"devices"},
		{"devices", "remove", "x"},
		{"devices", "list", "extra"},
		{"devices", "revoke"},
		{"devices", "revoke", "a", "b"},
		{"devices", "rename", "a"},
		{"devices", "rename", "a", "b", "c"},
	} {
		code, stdout, stderr := runCLI(t, args...)
		if code != 2 || stdout != "" || !strings.HasPrefix(stderr, "Usage: tmuxde devices") {
			t.Errorf("%v: exit %d, stdout %q, stderr %q", args, code, stdout, stderr)
		}
	}
	code, stdout, _ := runCLI(t, "devices", "--help")
	if code != 0 || !strings.HasPrefix(stdout, "Usage: tmuxde devices") {
		t.Errorf("--help: exit %d, stdout %q", code, stdout)
	}
}

func TestDevicesRefusesRelativeConfigDir(t *testing.T) {
	t.Setenv("TMUXDE_CONFIG_DIR", "relative")
	code, stdout, stderr := runCLI(t, "devices", "list")
	if code != 1 || stdout != "" || stderr != "TMUXDE_CONFIG_DIR must be an absolute path\n" {
		t.Errorf("exit %d, stdout %q, stderr %q", code, stdout, stderr)
	}
}
