package shell

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

// Settings is what the desktop app keeps between launches.
type Settings struct {
	// Server is the last server origin the user connected to.
	Server string `json:"server,omitempty"`
	// Window is the last window size. Nil uses the default size. Position
	// is not kept, so a missing display never strands the window.
	Window *Bounds `json:"window,omitempty"`
	// NativeTitleBar shows the macOS title bar. Off, the UI draws its tabs
	// in the title bar row next to the window buttons.
	NativeTitleBar bool `json:"nativeTitleBar,omitempty"`
	// AutoUpdate checks GitHub for a new version once a day. Off until the
	// user turns it on, so the app makes no public requests by itself.
	AutoUpdate bool `json:"autoUpdate,omitempty"`
	// LastUpdateCheck is when the last check finished.
	LastUpdateCheck time.Time `json:"lastUpdateCheck,omitzero"`
	// SkippedVersion is a version automatic checks stay quiet about. A
	// manual check still offers it.
	SkippedVersion string `json:"skippedVersion,omitempty"`
	// PendingUpdate is the version the app restarted to install. The next
	// launch compares it with its own version to report a failed swap.
	PendingUpdate string `json:"pendingUpdate,omitempty"`
}

// UpdateEvery is how often automatic checks run.
const UpdateEvery = 24 * time.Hour

// UpdateDue reports whether an automatic check should run at now.
func (s Settings) UpdateDue(now time.Time) bool {
	return s.AutoUpdate && now.Sub(s.LastUpdateCheck) >= UpdateEvery
}

// Bounds is a window size in screen points.
type Bounds struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

// Smallest size worth restoring. Anything smaller is a broken save.
const (
	minWidth  = 480
	minHeight = 320
)

// Usable reports whether b is worth restoring.
func (b *Bounds) Usable() bool {
	return b != nil && b.Width >= minWidth && b.Height >= minHeight
}

// SettingsPath is the settings file in the user config directory:
// ~/Library/Application Support/TmuxDE/desktop.json on macOS.
func SettingsPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "TmuxDE", "desktop.json"), nil
}

// LoadSettings reads path. A missing file gives empty settings. A saved
// server that no longer passes NormalizeServer is dropped, so the start
// page asks again.
func LoadSettings(path string) (Settings, error) {
	var s Settings
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	if err := json.Unmarshal(data, &s); err != nil {
		return Settings{}, err
	}
	if s.Server != "" {
		if s.Server, err = NormalizeServer(s.Server); err != nil {
			s.Server = ""
		}
	}
	if !s.Window.Usable() {
		s.Window = nil
	}
	return s, nil
}

// SaveSettings writes s to path through a temporary file, readable only by
// the user.
func SaveSettings(path string, s Settings) error {
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".desktop-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(append(data, '\n')); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
