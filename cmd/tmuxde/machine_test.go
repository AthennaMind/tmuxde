package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tmuxde/internal/machine"
	"tmuxde/internal/trust"
)

// add and rotate print one credential line with the hub key. revoke
// prints none. The hub key is made once and kept.
func TestMachineCredential(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TMUXDE_CONFIG_DIR", dir)
	var stdout, stderr bytes.Buffer
	if code := runMachine([]string{"add", "laptop"}, &stdout, &stderr); code != 0 {
		t.Fatalf("add exit %d: %s", code, stderr.String())
	}
	line := stdout.String()
	if strings.Count(line, "\n") != 1 || !strings.HasPrefix(line, trust.CredentialPrefix) {
		t.Fatalf("add printed %q", line)
	}
	token, hub, err := trust.ParseCredential(line)
	if err != nil {
		t.Fatal(err)
	}
	store, err := trust.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	key, err := store.HubKey()
	if err != nil {
		t.Fatal(err)
	}
	if !hub.Equal(key.PublicKey()) {
		t.Fatal("credential pins another hub key")
	}
	if !strings.Contains(stderr.String(), "Hub key: "+key.PublicKey().DisplayFingerprint()) {
		t.Fatalf("stderr %q lacks the hub key fingerprint", stderr.String())
	}
	if info, err := os.Stat(filepath.Join(dir, trust.HubKeyFile)); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("hub key file: %v", err)
	}
	records, err := machine.Records(dir)
	if err != nil || len(records) != 1 {
		t.Fatalf("records = %+v, %v", records, err)
	}
	id := records[0].ID

	stdout.Reset()
	stderr.Reset()
	if code := runMachine([]string{"rotate", id}, &stdout, &stderr); code != 0 {
		t.Fatalf("rotate exit %d: %s", code, stderr.String())
	}
	rotated, again, err := trust.ParseCredential(stdout.String())
	if err != nil || rotated == token || !again.Equal(hub) {
		t.Fatalf("rotate printed %q, %v", stdout.String(), err)
	}

	stdout.Reset()
	stderr.Reset()
	if code := runMachine([]string{"revoke", id}, &stdout, &stderr); code != 0 || stdout.Len() != 0 {
		t.Fatalf("revoke exit %d, stdout %q", code, stdout.String())
	}
	stdout.Reset()
	if code := runMachine([]string{"list"}, &stdout, &stderr); code != 0 || strings.Contains(stdout.String(), rotated) {
		t.Fatalf("list exit %d, stdout %q", code, stdout.String())
	}
}

// hub-key rotate swaps the hub key and says what follows: a restart of the
// server and a new credential for every enabled machine. Credentials from
// before pin the old key. add then pins the new one.
func TestMachineHubKeyRotate(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TMUXDE_CONFIG_DIR", dir)
	var stdout, stderr bytes.Buffer
	if code := runMachine([]string{"add", "laptop"}, &stdout, &stderr); code != 0 {
		t.Fatalf("add exit %d: %s", code, stderr.String())
	}
	_, pinned, err := trust.ParseCredential(stdout.String())
	if err != nil {
		t.Fatal(err)
	}
	if code := runMachine([]string{"add", "gone"}, &stdout, &stderr); code != 0 {
		t.Fatalf("add exit %d: %s", code, stderr.String())
	}
	records, err := machine.Records(dir)
	if err != nil || len(records) != 2 {
		t.Fatalf("records = %+v, %v", records, err)
	}
	if code := runMachine([]string{"revoke", records[1].ID}, &stdout, &stderr); code != 0 {
		t.Fatalf("revoke exit %d: %s", code, stderr.String())
	}

	stdout.Reset()
	stderr.Reset()
	if code := runMachine([]string{"hub-key", "rotate"}, &stdout, &stderr); code != 0 {
		t.Fatalf("hub-key rotate exit %d: %s", code, stderr.String())
	}
	store, err := trust.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	key, err := store.HubKey()
	if err != nil {
		t.Fatal(err)
	}
	if key.PublicKey().Equal(pinned) {
		t.Fatal("hub key did not change")
	}
	out := stdout.String()
	for _, want := range []string{
		"Old hub key: " + pinned.DisplayFingerprint(),
		"New hub key: " + key.PublicKey().DisplayFingerprint(),
		"Restart the server",
		"tmuxde machine rotate",
		records[0].ID + "\tlaptop",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, records[1].ID) {
		t.Errorf("output lists the revoked machine:\n%s", out)
	}
	if info, err := os.Stat(filepath.Join(dir, trust.HubKeyFile)); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("hub key file: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, trust.HubKeyBackupFile)); !os.IsNotExist(err) {
		t.Fatalf("backup left behind: %v", err)
	}

	stdout.Reset()
	if code := runMachine([]string{"rotate", records[0].ID}, &stdout, &stderr); code != 0 {
		t.Fatalf("rotate exit %d: %s", code, stderr.String())
	}
	if _, hub, err := trust.ParseCredential(stdout.String()); err != nil || !hub.Equal(key.PublicKey()) {
		t.Fatalf("reissued credential pins another key: %v", err)
	}

	for _, args := range [][]string{{"hub-key"}, {"hub-key", "show"}, {"hub-key", "rotate", "now"}} {
		if code := runMachine(args, &stdout, &stderr); code != 2 {
			t.Errorf("%v exit %d, want 2", args, code)
		}
	}
}

// A damaged hub key stops add before a token is issued.
func TestMachineAddKeepsDamagedHubKey(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TMUXDE_CONFIG_DIR", dir)
	path := filepath.Join(dir, trust.HubKeyFile)
	if err := os.WriteFile(path, []byte("damaged"), 0o600); err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	if code := runMachine([]string{"add", "laptop"}, &stdout, &stderr); code == 0 || stdout.Len() != 0 {
		t.Fatalf("add exit %d, stdout %q", code, stdout.String())
	}
	if records, err := machine.Records(dir); err != nil || len(records) != 0 {
		t.Fatalf("records = %+v, %v", records, err)
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != "damaged" {
		t.Fatal("damaged hub key was replaced")
	}
}
