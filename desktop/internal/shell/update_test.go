package shell

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

const testBundleID = "com.athennamind.tmuxde"

func TestSignerRequirement(t *testing.T) {
	cert, err := os.ReadFile("../../build/darwin/codesign.crt")
	if err != nil {
		t.Fatal(err)
	}
	got, err := SignerRequirement(testBundleID, cert)
	if err != nil {
		t.Fatal(err)
	}
	// Changing the certificate changes this hash. Installed apps then reject
	// updates, so a new certificate needs a release that trusts both.
	want := `identifier "com.athennamind.tmuxde" and certificate leaf = H"1202b065305938eb25ee34f0754724e8527d8ff2"`
	if got != want {
		t.Errorf("SignerRequirement = %s, want %s", got, want)
	}
	if _, err := SignerRequirement(testBundleID, []byte("not a certificate")); err == nil {
		t.Error("SignerRequirement accepted text that is not PEM")
	}
}

func TestPlistString(t *testing.T) {
	data, err := os.ReadFile("../../build/darwin/Info.plist")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		key, want string
		ok        bool
	}{
		{key: "CFBundleIdentifier", want: testBundleID, ok: true},
		{key: "CFBundleShortVersionString", want: "__VERSION__", ok: true},
		{key: "NSHighResolutionCapable"},
		{key: "NSAllowsLocalNetworking"},
		{key: "Missing"},
	} {
		got, ok := PlistString(data, tc.key)
		if got != tc.want || ok != tc.ok {
			t.Errorf("PlistString(%s) = %q, %v, want %q, %v", tc.key, got, ok, tc.want, tc.ok)
		}
	}
	if _, ok := PlistString([]byte("bplist00"), "CFBundleIdentifier"); ok {
		t.Error("binary plist matched")
	}
}

func TestBundlePath(t *testing.T) {
	got, err := BundlePath("/Applications/TmuxDE.app/Contents/MacOS/tmuxde-desktop")
	if err != nil || got != "/Applications/TmuxDE.app" {
		t.Errorf("BundlePath = %q, %v", got, err)
	}
	for _, exe := range []string{
		"/Users/me/go/bin/tmuxde-desktop",
		"/Applications/TmuxDE/Contents/MacOS/tmuxde-desktop",
		"/private/var/folders/x/T/AppTranslocation/1234/d/TmuxDE.app/Contents/MacOS/tmuxde-desktop",
	} {
		if _, err := BundlePath(exe); err == nil {
			t.Errorf("BundlePath(%s) gave no error", exe)
		}
	}
}

func TestCheckWritable(t *testing.T) {
	dir := t.TempDir()
	if err := CheckWritable(dir); err != nil {
		t.Fatal(err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Errorf("CheckWritable left %d files", len(entries))
	}
	if os.Geteuid() == 0 {
		t.Skip("root writes anywhere")
	}
	locked := filepath.Join(dir, "locked")
	if err := os.Mkdir(locked, 0o500); err != nil {
		t.Fatal(err)
	}
	if err := CheckWritable(locked); err == nil {
		t.Error("CheckWritable passed on a read only folder")
	}
}

func TestVerifyBundle(t *testing.T) {
	app := filepath.Join(t.TempDir(), "TmuxDE.app")
	if err := os.MkdirAll(filepath.Join(app, "Contents"), 0o755); err != nil {
		t.Fatal(err)
	}
	plist := func(id, version string) {
		t.Helper()
		data := `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>` +
			`<key>CFBundleIdentifier</key><string>` + id + `</string>` +
			`<key>CFBundleShortVersionString</key><string>` + version + `</string>` +
			`</dict></plist>`
		if err := os.WriteFile(filepath.Join(app, "Contents", "Info.plist"), []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	const requirement = `identifier "com.athennamind.tmuxde" and certificate leaf = H"00"`
	var args []string
	signed := func(_ context.Context, name string, a ...string) ([]byte, error) {
		args = append([]string{name}, a...)
		return nil, nil
	}
	// A real exit error, as codesign gives for a bad signature.
	exitErr := exec.Command("sh", "-c", "exit 3").Run()
	unsigned := func(context.Context, string, ...string) ([]byte, error) {
		return []byte("TmuxDE.app: test-requirement: code failed to satisfy specified code requirement(s)\n"), exitErr
	}
	missing := func(context.Context, string, ...string) ([]byte, error) {
		return nil, &fs.PathError{Op: "fork/exec", Path: "/usr/bin/codesign", Err: fs.ErrNotExist}
	}
	ctx := context.Background()

	plist(testBundleID, "1.2.3")
	if err := VerifyBundle(ctx, signed, app, requirement, testBundleID, "1.2.3"); err != nil {
		t.Fatal(err)
	}
	want := []string{"/usr/bin/codesign", "--verify", "--deep", "--strict", "-R", "=" + requirement, app}
	if !slices.Equal(args, want) {
		t.Errorf("codesign args = %q, want %q", args, want)
	}
	if err := VerifyBundle(ctx, signed, app, requirement, testBundleID, "1.2.3-rc.1"); err != nil {
		t.Errorf("prerelease version: %v", err)
	}
	err := VerifyBundle(ctx, unsigned, app, requirement, testBundleID, "1.2.3")
	if err == nil || !strings.Contains(err.Error(), "failed to satisfy") {
		t.Errorf("unsigned bundle: %v", err)
	}
	err = VerifyBundle(ctx, missing, app, requirement, testBundleID, "1.2.3")
	if err == nil || !strings.Contains(err.Error(), "could not run codesign") {
		t.Errorf("missing codesign: %v", err)
	}
	if err := VerifyBundle(ctx, signed, app, requirement, testBundleID, "1.2.4"); err == nil {
		t.Error("wrong version passed")
	}
	plist("com.example.other", "1.2.3")
	if err := VerifyBundle(ctx, signed, app, requirement, testBundleID, "1.2.3"); err == nil {
		t.Error("wrong bundle ID passed")
	}
	if err := VerifyBundle(ctx, signed, filepath.Dir(app), requirement, testBundleID, "1.2.3"); err == nil {
		t.Error("folder without .app passed")
	}
}

func TestUpdateDue(t *testing.T) {
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		s    Settings
		want bool
	}{
		{Settings{}, false},
		{Settings{AutoUpdate: true}, true},
		{Settings{AutoUpdate: true, LastUpdateCheck: now.Add(-time.Hour)}, false},
		{Settings{AutoUpdate: true, LastUpdateCheck: now.Add(-UpdateEvery)}, true},
		{Settings{LastUpdateCheck: now.Add(-48 * time.Hour)}, false},
	} {
		if got := tc.s.UpdateDue(now); got != tc.want {
			t.Errorf("UpdateDue(%+v) = %v, want %v", tc.s, got, tc.want)
		}
	}
}

// fakeGitHub serves one release the way the GitHub API does.
func fakeGitHub(t *testing.T, tag string, checksums bool) *httptest.Server {
	t.Helper()
	archive := []byte("app archive bytes")
	sum := sha256.Sum256(archive)
	name := AppArchive(strings.TrimPrefix(tag, "v"))
	mux := http.NewServeMux()
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	assets := []map[string]any{
		// A server archive for macOS comes first, like in real releases.
		{"id": 1, "name": "tmuxde_" + strings.TrimPrefix(tag, "v") + "_darwin_arm64.tar.gz", "size": 9, "url": srv.URL + "/assets/1"},
		{"id": 2, "name": name, "size": len(archive), "url": srv.URL + "/assets/2"},
	}
	if checksums {
		assets = append(assets, map[string]any{"id": 3, "name": UpdateChecksums, "size": 1, "url": srv.URL + "/assets/3"})
	}
	mux.HandleFunc("/repos/"+UpdateRepository+"/releases/latest", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"tag_name": tag, "name": "TmuxDE " + tag, "html_url": "https://github.com/" + UpdateRepository + "/releases/tag/" + tag,
			"assets": assets,
		})
	})
	mux.HandleFunc("/assets/1", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("server!!!")) })
	mux.HandleFunc("/assets/2", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(archive) })
	mux.HandleFunc("/assets/3", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, hex.EncodeToString(sum[:])+"  "+name+"\n")
	})
	return srv
}

func TestFeed(t *testing.T) {
	ctx := context.Background()
	req := updater.CheckRequest{CurrentVersion: "0.0.12", Platform: "darwin", Arch: "arm64"}
	srv := fakeGitHub(t, "v0.0.13", true)
	feed, err := NewFeed(srv.Client(), srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	rel, err := feed.Check(ctx, req)
	if err != nil || rel == nil {
		t.Fatalf("Check = %+v, %v", rel, err)
	}
	if rel.Version != "0.0.13" || rel.Artifact.Filename != AppArchive("0.0.13") {
		t.Errorf("release = %s %s", rel.Version, rel.Artifact.Filename)
	}
	sum := sha256.Sum256([]byte("app archive bytes"))
	if rel.Verification == nil || hex.EncodeToString(rel.Verification.Digest) != hex.EncodeToString(sum[:]) {
		t.Errorf("verification = %+v", rel.Verification)
	}
	var body strings.Builder
	if err := feed.Download(ctx, rel, &body, func(int64, int64) {}); err != nil || body.String() != "app archive bytes" {
		t.Errorf("Download = %q, %v", body.String(), err)
	}

	for _, current := range []string{"0.0.13", "0.0.14"} {
		req.CurrentVersion = current
		if rel, err := feed.Check(ctx, req); rel != nil || err != nil {
			t.Errorf("Check from %s = %+v, %v, want nothing", current, rel, err)
		}
	}
	// Local and CI builds update to the newest release.
	req.CurrentVersion = "0.0.0-local"
	if rel, err := feed.Check(ctx, req); rel == nil || err != nil {
		t.Errorf("Check from local build = %+v, %v", rel, err)
	}

	bare := fakeGitHub(t, "v0.0.13", false)
	feed, err = NewFeed(bare.Client(), bare.URL)
	if err != nil {
		t.Fatal(err)
	}
	req.CurrentVersion = "0.0.12"
	if _, err := feed.Check(ctx, req); err == nil || !strings.Contains(err.Error(), "no checksum") {
		t.Errorf("release without checksums: %v", err)
	}
}

// TestVerifyBundleSigned runs codesign on a real signed app. The macOS CI
// job sets both variables after signing with a throwaway certificate.
func TestVerifyBundleSigned(t *testing.T) {
	app, certPath := os.Getenv("TMUXDE_TEST_SIGNED_APP"), os.Getenv("TMUXDE_TEST_SIGNING_CERT")
	if app == "" || certPath == "" {
		t.Skip("set TMUXDE_TEST_SIGNED_APP and TMUXDE_TEST_SIGNING_CERT on macOS")
	}
	cert, err := os.ReadFile(certPath)
	if err != nil {
		t.Fatal(err)
	}
	requirement, err := SignerRequirement(testBundleID, cert)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(app, "Contents", "Info.plist"))
	if err != nil {
		t.Fatal(err)
	}
	version, _ := PlistString(data, "CFBundleShortVersionString")
	ctx := context.Background()
	if err := VerifyBundle(ctx, RunCommand, app, requirement, testBundleID, version); err != nil {
		t.Fatalf("signed app failed: %v", err)
	}
	project, err := os.ReadFile("../../build/darwin/codesign.crt")
	if err != nil {
		t.Fatal(err)
	}
	other, err := SignerRequirement(testBundleID, project)
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyBundle(ctx, RunCommand, app, other, testBundleID, version); err == nil {
		t.Fatal("app signed by another certificate passed")
	}
}
