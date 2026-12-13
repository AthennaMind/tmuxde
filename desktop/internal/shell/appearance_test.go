package shell

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNewAppearance(t *testing.T) {
	for _, tc := range []struct {
		mode, scheme, background string
		want                     Appearance
	}{
		{"system", "dark", "#0a0b0a", Appearance{"system", "dark", "#0a0b0a"}},
		{"system", "light", "#FCFDFB", Appearance{"system", "light", "#fcfdfb"}},
		{"dark", "dark", "#2E3440", Appearance{"dark", "dark", "#2e3440"}},
		{"light", "light", "#fdf6e3", Appearance{"light", "light", "#fdf6e3"}},
	} {
		got, err := NewAppearance(tc.mode, tc.scheme, tc.background)
		if err != nil || got != tc.want {
			t.Errorf("NewAppearance(%q, %q, %q) = %+v, %v", tc.mode, tc.scheme, tc.background, got, err)
		}
	}
	for _, tc := range [][3]string{
		{"", "dark", "#0a0b0a"},
		{"auto", "dark", "#0a0b0a"},
		{"Dark", "dark", "#0a0b0a"},
		{"system", "", "#0a0b0a"},
		{"system", "black", "#0a0b0a"},
		{"dark", "light", "#0a0b0a"},
		{"light", "dark", "#0a0b0a"},
		{"dark", "dark", ""},
		{"dark", "dark", "#0a0b0"},
		{"dark", "dark", "#0a0b0a0"},
		{"dark", "dark", "#0a0b0aff"},
		{"dark", "dark", "0a0b0a"},
		{"dark", "dark", "#0g0b0a"},
		{"dark", "dark", "#0a0b0a\n"},
		{"dark", "dark", " #0a0b0a"},
		{"dark", "dark", "red"},
		{"dark", "dark", "rgb(1,2,3)"},
		{"dark", "dark", "#0a0b0a}body{background:url(x)"},
		{"dark", "dark", "#K0b0a0"},
	} {
		if got, err := NewAppearance(tc[0], tc[1], tc[2]); err == nil {
			t.Errorf("NewAppearance(%q, %q, %q) = %+v, want error", tc[0], tc[1], tc[2], got)
		}
	}
}

func TestParseAppearanceMessage(t *testing.T) {
	server := "https://dev.example.com"
	page := SenderOf("https://dev.example.com/m/alpha", true, server)
	start := SenderOf("wails://localhost/", true, server)
	child := SenderOf("https://dev.example.com/", false, server)
	foreign := SenderOf("https://evil.test/", true, server)

	m, ok, err := ParseMessage(`tmuxde:{"type":"appearance","mode":"system","scheme":"light","background":"#FCFDFB"}`, page, server)
	if !ok || err != nil || m.Type != TypeAppearance {
		t.Fatalf("appearance from server page: ok=%v err=%v", ok, err)
	}
	if m.Appearance == nil || *m.Appearance != (Appearance{"system", "light", "#fcfdfb"}) {
		t.Fatalf("Appearance = %+v", m.Appearance)
	}

	valid := `tmuxde:{"type":"appearance","mode":"dark","scheme":"dark","background":"#0a0b0a"}`
	for _, from := range []Sender{start, child, foreign} {
		if m, ok, err := ParseMessage(valid, from, server); !ok || err == nil || m.Appearance != nil {
			t.Errorf("appearance from sender %v: ok=%v err=%v", from, ok, err)
		}
	}
	for _, raw := range []string{
		`tmuxde:{"type":"appearance"}`,
		`tmuxde:{"type":"appearance","mode":"dark","scheme":"dark"}`,
		`tmuxde:{"type":"appearance","mode":"dark","scheme":"dark","background":"red"}`,
		`tmuxde:{"type":"appearance","mode":"dark","scheme":"light","background":"#0a0b0a"}`,
		`tmuxde:{"type":"appearance","mode":"night","scheme":"dark","background":"#0a0b0a"}`,
		`tmuxde:{"type":"appearance","mode":"dark","scheme":"dark","background":1}`,
		`tmuxde:{"type":"appearance","mode":"dark","scheme":"dark","background":"#0a0b0a;color:red"}`,
	} {
		if m, ok, err := ParseMessage(raw, page, server); !ok || err == nil || m.Appearance != nil {
			t.Errorf("ParseMessage(%s) ok=%v err=%v, want error", raw, ok, err)
		}
	}
	// A page cannot set the checked value itself.
	m, _, err = ParseMessage(`tmuxde:{"type":"open","url":"https://github.com/","Appearance":{"mode":"dark"}}`, page, server)
	if err != nil || m.Appearance != nil {
		t.Errorf("open with Appearance = %+v, %v", m.Appearance, err)
	}
}

func TestSettingsAppearance(t *testing.T) {
	path := filepath.Join(t.TempDir(), "TmuxDE", "desktop.json")
	var s Settings
	a := Appearance{"light", "light", "#fdf6e3"}
	if !s.SetAppearance(a) {
		t.Fatal("first SetAppearance reported no change")
	}
	held := s.Appearance
	if s.SetAppearance(a) {
		t.Error("same SetAppearance reported a change")
	}
	if !s.SetAppearance(Appearance{"system", "light", "#fdf6e3"}) {
		t.Error("new mode reported no change")
	}
	if *held != a {
		t.Errorf("SetAppearance edited the old value: %+v", *held)
	}
	s.Server = "https://dev.example.com"
	if err := SaveSettings(path, s); err != nil {
		t.Fatal(err)
	}
	got, err := LoadSettings(path)
	if err != nil || got.Appearance == nil || *got.Appearance != *s.Appearance {
		t.Fatalf("LoadSettings = %+v, %v", got.Appearance, err)
	}

	for _, stored := range []string{
		`{"mode":"night","scheme":"dark","background":"#0a0b0a"}`,
		`{"mode":"dark","scheme":"light","background":"#0a0b0a"}`,
		`{"mode":"dark","scheme":"dark","background":"url(x)"}`,
		`{"mode":"dark","scheme":"dark"}`,
		`{"mode":1}`,
		`"dark"`,
		`[]`,
		`{}`,
	} {
		data := `{"server":"https://dev.example.com","nativeTitleBar":true,"appearance":` + stored + `}`
		if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
		got, err := LoadSettings(path)
		if err != nil || got.Appearance != nil || got.Server != "https://dev.example.com" || !got.NativeTitleBar {
			t.Errorf("stored %s: LoadSettings = %+v, %v", stored, got, err)
		}
	}

	if err := os.WriteFile(path, []byte(`{"appearance":{"mode":"dark","scheme":"dark","background":"#2E3440"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err = LoadSettings(path)
	if err != nil || got.Appearance == nil || got.Appearance.Background != "#2e3440" {
		t.Errorf("upper case background: %+v, %v", got.Appearance, err)
	}
}

func TestWindowAppearance(t *testing.T) {
	if r, g, b := BackgroundRGB(nil); r != 0x0a || g != 0x0b || b != 0x0a {
		t.Errorf("default background = %x %x %x", r, g, b)
	}
	if r, g, b := BackgroundRGB(&Appearance{"light", "light", "#fdf6e3"}); r != 0xfd || g != 0xf6 || b != 0xe3 {
		t.Errorf("light background = %x %x %x", r, g, b)
	}
	if r, g, b := BackgroundRGB(&Appearance{"dark", "dark", "bad"}); r != 0x0a || g != 0x0b || b != 0x0a {
		t.Errorf("bad background = %x %x %x", r, g, b)
	}
	for a, want := range map[*Appearance]string{
		nil:                             "",
		{"system", "dark", "#0a0b0a"}:   "",
		{"system", "light", "#fcfdfb"}:  "",
		{"dark", "dark", "#0a0b0a"}:     MacDarkAqua,
		{"light", "light", "#fcfdfb"}:   MacAqua,
		{"unknown", "light", "#fcfdfb"}: "",
	} {
		if got := MacAppearanceName(a); got != want {
			t.Errorf("MacAppearanceName(%+v) = %q, want %q", a, got, want)
		}
	}
}

func TestWindowAppearanceName(t *testing.T) {
	light := &Appearance{"light", "light", "#fcfdfb"}
	for _, tc := range []struct {
		a    *Appearance
		url  string
		want string
	}{
		{light, StartPageURL, MacAqua},
		{&Appearance{"dark", "dark", "#0a0b0a"}, StartPageURL, MacDarkAqua},
		{&Appearance{"system", "dark", "#0a0b0a"}, StartPageURL, ""},
		{nil, StartPageURL, ""},
		// A server page, which may be older than the appearance message.
		{light, "https://tmuxde.example/", ""},
		{light, "", ""},
	} {
		if got := WindowAppearanceName(tc.a, tc.url); got != tc.want {
			t.Errorf("WindowAppearanceName(%+v, %q) = %q, want %q", tc.a, tc.url, got, tc.want)
		}
	}
}

func TestStartCSS(t *testing.T) {
	for _, tc := range []struct {
		a    *Appearance
		want string
	}{
		{nil, ""},
		{&Appearance{"dark", "dark", "#2e3440"}, ":root{--background:#2e3440}\n"},
		{&Appearance{"light", "light", "#fdf6e3"}, "@import \"light.css\";\n:root{--background:#fdf6e3}\n"},
		{
			&Appearance{"system", "light", "#fdf6e3"},
			"@import \"light.css\" (prefers-color-scheme: light);\n@media (prefers-color-scheme: light){:root{--background:#fdf6e3}}\n",
		},
		{
			&Appearance{"system", "dark", "#2e3440"},
			"@import \"light.css\" (prefers-color-scheme: light);\n@media (prefers-color-scheme: dark){:root{--background:#2e3440}}\n",
		},
		{&Appearance{"dark", "dark", "#0a0b0a}body{x:url(y)"}, ""},
	} {
		if got := StartCSS(tc.a); got != tc.want {
			t.Errorf("StartCSS(%+v) = %q, want %q", tc.a, got, tc.want)
		}
	}
}

func TestStartAssets(t *testing.T) {
	static := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "static "+r.URL.Path)
	})
	current := &Appearance{"light", "light", "#fdf6e3"}
	h := StartAssets(static, func() *Appearance { return current })

	get := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}
	if rec := get("/start.css"); rec.Body.String() != "static /start.css" {
		t.Errorf("static file = %q", rec.Body.String())
	}
	rec := get(StartCSSPath)
	if !strings.Contains(rec.Body.String(), "--background:#fdf6e3") {
		t.Errorf("appearance.css = %q", rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/css") {
		t.Errorf("appearance.css headers = %v", rec.Header())
	}
	current = nil
	if rec := get(StartCSSPath); rec.Body.String() != "" || rec.Code != http.StatusOK {
		t.Errorf("default appearance.css = %d %q", rec.Code, rec.Body.String())
	}
}
