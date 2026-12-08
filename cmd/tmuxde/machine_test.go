package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tmuxde/internal/machine"
	"tmuxde/internal/seal"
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

// list shows the pinned node key by fingerprint. forget-key clears only
// the pin, prints no credential and refuses an unknown machine.
func TestMachineForgetKey(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TMUXDE_CONFIG_DIR", dir)
	var stdout, stderr bytes.Buffer
	if code := runMachine([]string{"add", "laptop"}, &stdout, &stderr); code != 0 {
		t.Fatalf("add exit %d: %s", code, stderr.String())
	}
	records, err := machine.Records(dir)
	if err != nil || len(records) != 1 {
		t.Fatalf("records = %+v, %v", records, err)
	}
	id := records[0].ID
	list := func() string {
		t.Helper()
		var out, errs bytes.Buffer
		if code := runMachine([]string{"list"}, &out, &errs); code != 0 {
			t.Fatalf("list exit %d: %s", code, errs.String())
		}
		return out.String()
	}
	if got, want := list(), id+"\tenabled\tlaptop\tunpinned\n"; got != want {
		t.Fatalf("list %q, want %q", got, want)
	}

	// The hub pins a key on the agent's first connect.
	key, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	records[0].NodeKey = base64.StdEncoding.EncodeToString(key.PublicKey().Bytes())
	b, err := json.Marshal(records)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "machines.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	if got, want := list(), id+"\tenabled\tlaptop\t"+key.PublicKey().DisplayFingerprint()+"\n"; got != want {
		t.Fatalf("list %q, want %q", got, want)
	}

	stdout.Reset()
	stderr.Reset()
	if code := runMachine([]string{"forget-key", id}, &stdout, &stderr); code != 0 {
		t.Fatalf("forget-key exit %d: %s", code, stderr.String())
	}
	if strings.HasPrefix(stdout.String(), trust.CredentialPrefix) || !strings.Contains(stdout.String(), "Node key forgotten") {
		t.Fatalf("forget-key printed %q", stdout.String())
	}
	after, err := machine.Records(dir)
	if err != nil || len(after) != 1 || after[0].NodeKey != "" || after[0].Hash != records[0].Hash || after[0].Revoked {
		t.Fatalf("records after forget-key = %+v, %v", after, err)
	}
	if got := list(); !strings.HasSuffix(got, "\tunpinned\n") {
		t.Fatalf("list after forget-key %q", got)
	}
	if code := runMachine([]string{"forget-key", "missing"}, &stdout, &stderr); code != 1 {
		t.Fatalf("forget-key of an unknown machine exit %d", code)
	}
	if code := runMachine([]string{"forget-key"}, &stdout, &stderr); code != 2 {
		t.Fatalf("forget-key without an ID exit %d", code)
	}
	if _, err := os.Stat(filepath.Join(dir, trust.HubKeyFile)); err != nil {
		t.Fatalf("hub key from add: %v", err)
	}
}
