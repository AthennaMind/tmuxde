package shell

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

// Appearance is the theme the server UI shows. The window takes its
// background and macOS appearance from it, and the start page matches it
// on the next launch. Servers older than the appearance message never send
// one, so the window keeps the default look.
type Appearance struct {
	// Mode is the user's choice: "system", "dark" or "light".
	Mode string `json:"mode"`
	// Scheme is the scheme on screen: "dark" or "light". An explicit mode
	// is its own scheme.
	Scheme string `json:"scheme"`
	// Background is the page background as lower case #rrggbb.
	Background string `json:"background"`
}

// Modes and schemes of an appearance.
const (
	ModeSystem  = "system"
	ModeDark    = "dark"
	ModeLight   = "light"
	SchemeDark  = "dark"
	SchemeLight = "light"
)

// DefaultBackground is the window colour until a server reports a theme.
const DefaultBackground = "#0a0b0a"

// backgroundPattern takes either case. NewAppearance stores lower case.
var backgroundPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// NewAppearance checks the fields of an appearance message and returns
// them with the background in lower case. Anything else is an error.
func NewAppearance(mode, scheme, background string) (Appearance, error) {
	if scheme != SchemeDark && scheme != SchemeLight {
		return Appearance{}, errors.New("appearance scheme must be dark or light")
	}
	switch mode {
	case ModeSystem:
	case ModeDark, ModeLight:
		if mode != scheme {
			return Appearance{}, errors.New("appearance scheme must match an explicit mode")
		}
	default:
		return Appearance{}, errors.New("appearance mode must be system, dark or light")
	}
	if !backgroundPattern.MatchString(background) {
		return Appearance{}, errors.New("appearance background must be #rrggbb")
	}
	return Appearance{Mode: mode, Scheme: scheme, Background: strings.ToLower(background)}, nil
}

// UnmarshalJSON reads a saved appearance. A damaged entry reads as empty,
// which LoadSettings then drops, so it never costs the rest of the file.
func (a *Appearance) UnmarshalJSON(data []byte) error {
	type plain Appearance
	var p plain
	if err := json.Unmarshal(data, &p); err != nil {
		*a = Appearance{}
		return nil
	}
	*a = Appearance(p)
	return nil
}

// BackgroundRGB is the window colour for a. Nil gives DefaultBackground.
func BackgroundRGB(a *Appearance) (r, g, b uint8) {
	hex := DefaultBackground
	if a != nil && backgroundPattern.MatchString(a.Background) {
		hex = a.Background
	}
	n, err := strconv.ParseUint(hex[1:], 16, 32)
	if err != nil {
		return 0x0a, 0x0b, 0x0a
	}
	return uint8(n >> 16), uint8(n >> 8), uint8(n)
}

// macOS appearance names.
const (
	MacAqua     = "NSAppearanceNameAqua"
	MacDarkAqua = "NSAppearanceNameDarkAqua"
)

// MacAppearanceName is the macOS appearance a window takes for a: DarkAqua
// or Aqua for an explicit mode. It is empty for system mode and for nil,
// so the window follows the system. A pinned appearance in system mode
// would freeze the scheme, since the webview reports prefers-color-scheme
// from the appearance of its view.
func MacAppearanceName(a *Appearance) string {
	if a == nil {
		return ""
	}
	switch a.Mode {
	case ModeDark:
		return MacDarkAqua
	case ModeLight:
		return MacAqua
	}
	return ""
}

// StartPageURL is the URL of the bundled start page in a window.
const StartPageURL = "/"

// WindowAppearanceName is the macOS appearance a new window at url takes.
// Only the start page gets the saved one. A server page starts with none:
// a server older than the appearance message never sends one, and a
// pinned appearance would hold its System mode on the saved scheme. A
// newer server sets it with its first message.
func WindowAppearanceName(a *Appearance, url string) string {
	if url != StartPageURL {
		return ""
	}
	return MacAppearanceName(a)
}

// StartCSS is the stylesheet that makes the start page match a. start.css
// holds the dark colours and light.css the light ones. Nil keeps the dark
// default. In system mode the saved background applies only while the
// system shows the saved scheme; the other scheme keeps its default.
func StartCSS(a *Appearance) string {
	if a == nil {
		return ""
	}
	// NewAppearance and LoadSettings let only #rrggbb through. Check again,
	// since this text becomes CSS.
	if !backgroundPattern.MatchString(a.Background) {
		return ""
	}
	background := ":root{--background:" + strings.ToLower(a.Background) + "}"
	const lightSystem = `@import "light.css" (prefers-color-scheme: light);` + "\n"
	switch {
	case a.Mode == ModeSystem:
		return lightSystem + "@media (prefers-color-scheme: " + shownScheme(a) + "){" + background + "}\n"
	case shownScheme(a) == SchemeLight:
		return `@import "light.css";` + "\n" + background + "\n"
	default:
		return background + "\n"
	}
}

// shownScheme is a.Scheme, with anything but light read as dark.
func shownScheme(a *Appearance) string {
	if a.Scheme == SchemeLight {
		return SchemeLight
	}
	return SchemeDark
}

// StartCSSPath is where the start page loads StartCSS.
const StartCSSPath = "/appearance.css"

// StartAssets serves the start page files from static, and StartCSS for
// the appearance current returns at StartCSSPath. The stylesheet is never
// cached, so each start page load shows the last theme.
func StartAssets(static http.Handler, current func() *Appearance) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != StartCSSPath {
			static.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = io.WriteString(w, StartCSS(current()))
	})
}
