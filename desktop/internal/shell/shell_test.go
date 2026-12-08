package shell

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNormalizeServer(t *testing.T) {
	for _, tc := range []struct {
		in, want string
		fails    bool
	}{
		{in: "dev.example.com", want: "https://dev.example.com"},
		{in: " https://Dev.Example.com:443/ ", want: "https://dev.example.com"},
		{in: "https://dev.example.com:18443", want: "https://dev.example.com:18443"},
		{in: "http://localhost:24200", want: "http://localhost:24200"},
		{in: "http://127.0.0.1:24200", want: "http://127.0.0.1:24200"},
		{in: "http://[::1]:24200", want: "http://[::1]:24200"},
		{in: "https://[fd00::1]:8443", want: "https://[fd00::1]:8443"},
		{in: "", fails: true},
		{in: "http://10.0.0.5:24200", fails: true},
		{in: "ftp://dev.example.com", fails: true},
		{in: "https://user:pass@dev.example.com", fails: true},
		{in: "https://dev.example.com/login", fails: true},
		{in: "https://dev.example.com/?x=1", fails: true},
		{in: "https://", fails: true},
	} {
		got, err := NormalizeServer(tc.in)
		if tc.fails {
			if err == nil {
				t.Errorf("NormalizeServer(%q) = %q, want error", tc.in, got)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Errorf("NormalizeServer(%q) = %q, %v, want %q", tc.in, got, err, tc.want)
		}
	}
}

func TestSameOriginAndStartPage(t *testing.T) {
	server := "https://dev.example.com:18443"
	if !SameOrigin("https://DEV.example.com:18443/m/alpha/s/1?x=1", server) {
		t.Error("same origin with path and case was rejected")
	}
	for _, raw := range []string{
		"https://dev.example.com/",
		"http://dev.example.com:18443/",
		"https://dev.example.com.evil.test:18443/",
		"wails://localhost/",
		"",
	} {
		if SameOrigin(raw, server) {
			t.Errorf("SameOrigin(%q) = true", raw)
		}
	}
	if SameOrigin("https://a.test/", "") {
		t.Error("empty server matched")
	}
	for raw, want := range map[string]bool{
		"wails://localhost/":            true,
		"wails://localhost/index.html":  true,
		"http://wails.localhost/":       true,
		"wails://evil.test/":            false,
		"https://localhost/":            false,
		"https://dev.example.com:18443": false,
	} {
		if got := IsStartPage(raw); got != want {
			t.Errorf("IsStartPage(%q) = %v, want %v", raw, got, want)
		}
	}
}

func TestParseMessage(t *testing.T) {
	server := "https://dev.example.com"
	start := SenderOf("wails://localhost/", true, server)
	page := SenderOf("https://dev.example.com/m/alpha", true, server)
	if start != StartPage || page != ServerPage {
		t.Fatalf("senders = %v, %v", start, page)
	}
	if got := SenderOf("https://dev.example.com/", false, server); got != Unknown {
		t.Errorf("child frame sender = %v, want Unknown", got)
	}
	if got := SenderOf("https://evil.test/", true, server); got != Unknown {
		t.Errorf("foreign sender = %v, want Unknown", got)
	}

	if _, ok, err := ParseMessage("wails:drag", page, server); ok || err != nil {
		t.Errorf("Wails message: ok=%v err=%v", ok, err)
	}
	accept := []struct {
		raw  string
		from Sender
	}{
		{`tmuxde:{"type":"hello"}`, start},
		{`tmuxde:{"type":"connect","server":"dev.example.com"}`, start},
		{`tmuxde:{"type":"open","url":"https://github.com/"}`, page},
		{`tmuxde:{"type":"open","url":"https://github.com/"}`, start},
		{`tmuxde:{"type":"download-sealed","url":"https://dev.example.com/file?machine=local&id=00112233445566778899aabbccddeeff&ticket=t","name":"a.txt","key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","fileId":"00112233445566778899aabbccddeeff","size":1}`, page},
		{`tmuxde:{"type":"save","name":"export.json","text":"{}"}`, page},
		{`tmuxde:{"type":"titlebar","native":true}`, page},
		{`tmuxde:{"type":"change-server"}`, page},
		{`tmuxde:{"type":"state"}`, page},
		{`tmuxde:{"type":"auto-update","enabled":true}`, page},
		{`tmuxde:{"type":"check-update"}`, page},
	}
	for _, tc := range accept {
		if _, ok, err := ParseMessage(tc.raw, tc.from, server); !ok || err != nil {
			t.Errorf("ParseMessage(%s) ok=%v err=%v", tc.raw, ok, err)
		}
	}
	reject := []struct {
		raw  string
		from Sender
	}{
		{`tmuxde:{"type":"connect","server":"evil.test"}`, page},
		{`tmuxde:{"type":"hello"}`, Unknown},
		{`tmuxde:{"type":"open","url":"https://github.com/"}`, Unknown},
		{`tmuxde:{"type":"open","url":"file:///etc/passwd"}`, page},
		{`tmuxde:{"type":"open","url":"javascript:alert(1)"}`, page},
		{`tmuxde:{"type":"download","url":"https://dev.example.com/file?path=%2Fa&ticket=t","name":"a.txt"}`, page},
		{`tmuxde:{"type":"download","url":"https://evil.test/file?path=a"}`, page},
		{`tmuxde:{"type":"download","url":"https://dev.example.com/other"}`, page},
		{`tmuxde:{"type":"download","url":"https://dev.example.com/file?path=a"}`, start},
		{`tmuxde:{"type":"download-sealed","url":"https://dev.example.com/file?machine=local&id=00112233445566778899aabbccddeeff&ticket=t","key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","fileId":"00112233445566778899aabbccddeeff"}`, start},
		{`tmuxde:{"type":"save","name":"a","text":"x"}`, start},
		{`tmuxde:{"type":"titlebar","native":true}`, start},
		{`tmuxde:{"type":"change-server"}`, start},
		{`tmuxde:{"type":"auto-update","enabled":true}`, start},
		{`tmuxde:{"type":"check-update"}`, Unknown},
		{`tmuxde:{"type":"quit"}`, page},
		{`tmuxde:not json`, page},
	}
	for _, tc := range reject {
		if _, ok, err := ParseMessage(tc.raw, tc.from, server); !ok || err == nil {
			t.Errorf("ParseMessage(%s) ok=%v err=%v, want error", tc.raw, ok, err)
		}
	}
	big := `tmuxde:{"type":"save","name":"a","text":"` + strings.Repeat("x", MaxSaveBytes+1) + `"}`
	if _, _, err := ParseMessage(big, page, server); err == nil {
		t.Error("oversized save was accepted")
	}
}

func TestSafeFileName(t *testing.T) {
	for in, want := range map[string]string{
		"report.pdf":             "report.pdf",
		"../../etc/passwd":       "passwd",
		`..\..\boot.ini`:         "boot.ini",
		".env":                   "env",
		"a\x00b\nc.txt":          "abc.txt",
		"name:with:colons":       "namewithcolons",
		"":                       "download",
		"/":                      "download",
		"..":                     "download",
		"你好.md":                  "你好.md",
		strings.Repeat("é", 150): strings.Repeat("é", 100),
	} {
		if got := SafeFileName(in); got != want {
			t.Errorf("SafeFileName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSettingsRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "TmuxDE", "desktop.json")
	empty, err := LoadSettings(path)
	if err != nil || empty.Server != "" || empty.Window != nil {
		t.Fatalf("missing file = %+v, %v", empty, err)
	}
	checked := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	want := Settings{
		Server: "https://dev.example.com", Window: &Bounds{Width: 1200, Height: 800}, NativeTitleBar: true,
		AutoUpdate: true, LastUpdateCheck: checked, SkippedVersion: "0.0.13", PendingUpdate: "0.0.14",
	}
	if err := SaveSettings(path, want); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("settings mode = %v, %v", info.Mode(), err)
	}
	got, err := LoadSettings(path)
	if err != nil || got.Server != want.Server || *got.Window != *want.Window || !got.NativeTitleBar {
		t.Fatalf("LoadSettings = %+v, %v", got, err)
	}
	if !got.AutoUpdate || !got.LastUpdateCheck.Equal(checked) || got.SkippedVersion != "0.0.13" || got.PendingUpdate != "0.0.14" {
		t.Fatalf("update settings = %+v", got)
	}

	if err := os.WriteFile(path, []byte(`{"server":"http://10.0.0.5","window":{"width":10,"height":10}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err = LoadSettings(path)
	if err != nil || got.Server != "" || got.Window != nil {
		t.Fatalf("invalid saved values kept: %+v, %v", got, err)
	}
}

func TestSupportsOverlayTitleBar(t *testing.T) {
	page := ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, page)
	}))
	defer srv.Close()
	ctx := context.Background()
	for body, want := range map[string]bool{
		`<head><meta name="tmuxde-desktop" content="titlebar-overlay" /></head>`: true,
		`<meta name="tmuxde-desktop" content="other titlebar-overlay">`:          true,
		`<meta name="tmuxde-desktop" content="titlebar-overlay-v2">`:             false,
		`<head><title>TmuxDE</title></head>`:                                     false,
	} {
		page = body
		if got := SupportsOverlayTitleBar(ctx, srv.Client(), srv.URL); got != want {
			t.Errorf("SupportsOverlayTitleBar(%q) = %v, want %v", body, got, want)
		}
	}
}

func TestSaveTextAndProbe(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/health" {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, "ok")
	}))
	defer srv.Close()
	ctx := context.Background()
	if err := Probe(ctx, srv.Client(), srv.URL); err != nil {
		t.Fatalf("Probe = %v", err)
	}
	dir := t.TempDir()
	dest := filepath.Join(dir, "b.json")
	if err := SaveText(dest, "{}"); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(dest); string(data) != "{}" {
		t.Fatalf("saved %q", data)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Fatalf("leftover files after save: %v", entries)
	}

	broken := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "down", http.StatusBadGateway)
	}))
	defer broken.Close()
	if err := Probe(ctx, broken.Client(), broken.URL); err == nil {
		t.Fatal("Probe accepted a 502")
	}
}

// A save removes the temporary files a crashed save left in its
// directory, once they are an hour old. Nothing else goes.
func TestSaveRemovesStaleTemps(t *testing.T) {
	dir := t.TempDir()
	old := time.Now().Add(-2 * time.Hour)
	file := func(name string, when time.Time) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte("plaintext"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, when, when); err != nil {
			t.Fatal(err)
		}
		return path
	}
	stale := []string{
		file(".tmuxde-download-123", old),
		file(".tmuxde-download-4294967295", old),
	}
	kept := []string{
		file(".tmuxde-download-456", time.Now()),
		file(".tmuxde-download-789", time.Now().Add(-50*time.Minute)),
		file(".tmuxde-download-123x", old),
		file(".tmuxde-download-", old),
		file(".tmuxde-download-12345678901", old),
		file(".tmuxde-download-12.part", old),
		file("tmuxde-download-123", old),
		file(".other-download-123", old),
		file("notes.txt", old),
	}
	sub := filepath.Join(dir, ".tmuxde-download-321")
	if err := os.Mkdir(sub, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(sub, old, old); err != nil {
		t.Fatal(err)
	}
	target := file("target.txt", old)
	link := filepath.Join(dir, ".tmuxde-download-654")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	kept = append(kept, sub, target, link)
	// A temp file in another directory is not this save's business.
	elsewhere := filepath.Join(t.TempDir(), ".tmuxde-download-123")
	if err := os.WriteFile(elsewhere, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(elsewhere, old, old); err != nil {
		t.Fatal(err)
	}
	kept = append(kept, elsewhere)

	if err := SaveText(filepath.Join(dir, "saved.json"), "{}"); err != nil {
		t.Fatal(err)
	}
	for _, path := range stale {
		if _, err := os.Lstat(path); !os.IsNotExist(err) {
			t.Errorf("%s left: %v", filepath.Base(path), err)
		}
	}
	for _, path := range kept {
		if _, err := os.Lstat(path); err != nil {
			t.Errorf("%s removed: %v", filepath.Base(path), err)
		}
	}
	if data, err := os.ReadFile(filepath.Join(dir, "saved.json")); err != nil || string(data) != "{}" {
		t.Fatalf("saved %q, %v", data, err)
	}
}

// The client times out a server that hangs but sets no overall timeout,
// so large downloads may take long.
func TestNewClient(t *testing.T) {
	c := NewClient()
	if c.Timeout != 0 {
		t.Errorf("overall timeout %v", c.Timeout)
	}
	tr, ok := c.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("transport %T", c.Transport)
	}
	if tr.DialContext == nil || tr.TLSHandshakeTimeout != tlsHandshakeTimeout ||
		tr.ResponseHeaderTimeout != responseHeaderTimeout || tr.IdleConnTimeout != idleConnTimeout {
		t.Errorf("transport timeouts: TLS %v, header %v, idle %v", tr.TLSHandshakeTimeout, tr.ResponseHeaderTimeout, tr.IdleConnTimeout)
	}
	if tr.Proxy == nil {
		t.Error("proxy settings dropped")
	}

	// A server that sends no header fails after responseHeaderTimeout.
	hang := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-hang }))
	defer srv.Close()
	defer close(hang)
	tr.ResponseHeaderTimeout = 50 * time.Millisecond
	res, err := c.Get(srv.URL)
	if err == nil {
		res.Body.Close()
		t.Fatal("hanging server answered")
	}
}
