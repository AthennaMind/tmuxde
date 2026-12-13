package main

// Updates. The app asks GitHub for a new version only when the user picks
// Check for Updates, or once a day after the user turns on automatic
// checks. Both stay off until then, so the app makes no public requests by
// itself. Only macOS updates, because the signature check uses codesign.

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/updater"

	"tmuxde/desktop/internal/shell"
)

// signerCert is the public half of the certificate releases sign with. An
// update installs only when codesign finds this certificate on it.
//
//go:embed build/darwin/codesign.crt
var signerCert []byte

const (
	checkTimeout   = 30 * time.Second
	installTimeout = 15 * time.Minute
	// firstAutoCheck waits after launch, so a check never slows startup.
	firstAutoCheck = time.Minute
)

const checkLabel = "Check for Updates..."

type updates struct {
	// requirement is empty when updates are off for this build.
	requirement string
	// item is the app menu entry. It shows progress while an update
	// installs.
	item *application.MenuItem
	// busy is held while a check or install runs.
	busy sync.Mutex
}

// setupUpdates prepares the Wails updater. It runs before the menu, which
// shows Check for Updates only when this works.
func (d *desktop) setupUpdates() {
	if runtime.GOOS != "darwin" {
		return
	}
	requirement, err := shell.SignerRequirement(bundleID, signerCert)
	if err != nil {
		log.Printf("updates: %v", err)
		return
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = checkTimeout
	// Each check and download carries its own deadline.
	feed, err := shell.NewFeed(&http.Client{Transport: transport}, "")
	if err != nil {
		log.Printf("updates: %v", err)
		return
	}
	err = d.app.Updater.Init(updater.Config{
		CurrentVersion: version,
		Providers:      []updater.Provider{feed},
		Window:         updater.WindowNone,
	})
	if err != nil {
		log.Printf("updates: %v", err)
		return
	}
	d.updates.requirement = requirement
}

func (d *desktop) canUpdate() bool {
	return d.updates.requirement != ""
}

// afterStart reports how the last update went, then runs automatic checks
// while the app is open.
func (d *desktop) afterStart() {
	if !d.canUpdate() {
		return
	}
	var pending string
	d.changeSettings(func(s *shell.Settings) {
		pending = s.PendingUpdate
		s.PendingUpdate = ""
	})
	if pending != "" && pending != version {
		d.warn("Update did not install",
			"TmuxDE restarted without version "+pending+". macOS may have blocked the change. "+
				"Allow TmuxDE under System Settings > Privacy & Security > App Management and check again. "+
				"The updater log is in "+filepath.Join(os.TempDir(), "wails-update-*.log")+".")
	}
	time.Sleep(firstAutoCheck)
	for {
		d.mu.Lock()
		due := d.settings.UpdateDue(time.Now())
		d.mu.Unlock()
		if due {
			d.checkForUpdates(false)
		}
		time.Sleep(time.Hour)
	}
}

// setAutoUpdate saves the switch. Turning it on checks soon, as a check is
// due when none ran in the last day.
func (d *desktop) setAutoUpdate(on bool) {
	if !d.canUpdate() {
		return
	}
	var due bool
	d.changeSettings(func(s *shell.Settings) {
		s.AutoUpdate = on
		due = s.UpdateDue(time.Now())
	})
	d.pushState()
	if due {
		d.checkForUpdates(false)
	}
}

// checkForUpdates asks GitHub for a newer release and offers it. A manual
// check reports every outcome. An automatic one speaks only when it finds
// a version the user has not skipped.
func (d *desktop) checkForUpdates(manual bool) {
	if !d.canUpdate() {
		return
	}
	if !d.updates.busy.TryLock() {
		if manual {
			d.info("Update in progress", "TmuxDE is already checking for updates.")
		}
		return
	}
	defer d.updates.busy.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), checkTimeout)
	rel, err := d.app.Updater.Check(ctx)
	cancel()
	d.changeSettings(func(s *shell.Settings) { s.LastUpdateCheck = time.Now() })
	switch {
	case err != nil && manual:
		d.fail("Could not check for updates", err)
		return
	case err != nil:
		log.Printf("updates: %v", err)
		return
	case rel == nil:
		if manual {
			d.info("TmuxDE is up to date", "Version "+version+" is the newest release.")
		}
		return
	}
	d.mu.Lock()
	skipped := d.settings.SkippedVersion == rel.Version
	d.mu.Unlock()
	if skipped && !manual {
		return
	}

	const (
		install = "Install and Restart"
		notes   = "Release Notes"
		skip    = "Skip This Version"
		later   = "Not Now"
	)
	buttons := []string{install, notes, later}
	if !manual {
		buttons = []string{install, notes, skip, later}
	}
	choice := d.ask("TmuxDE "+rel.Version+" is available",
		"You have version "+version+". The app restarts to install it. "+
			"tmux sessions keep running on the server.", buttons...)
	switch choice {
	case install:
		d.install(rel)
	case notes:
		if url, ok := rel.Metadata["github.release.htmlURL"].(string); ok && shell.ExternalURL(url) {
			d.openExternal(url)
		}
	case skip:
		d.changeSettings(func(s *shell.Settings) { s.SkippedVersion = rel.Version })
	}
}

// install downloads rel, checks its signature, then restarts into it. The
// Wails helper swaps the bundle once this process exits and keeps a backup
// until the new version launches.
func (d *desktop) install(rel *updater.Release) {
	err := d.installUpdate(rel)
	if err == nil {
		return
	}
	d.changeSettings(func(s *shell.Settings) { s.PendingUpdate = "" })
	d.setUpdateItem(checkLabel, true)
	d.fail("Update failed", err)
}

func (d *desktop) installUpdate(rel *updater.Release) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if exe, err = filepath.EvalSymlinks(exe); err != nil {
		return err
	}
	app, err := shell.BundlePath(exe)
	if err != nil {
		return err
	}
	if err := shell.CheckWritable(filepath.Dir(app)); err != nil {
		return err
	}

	d.setUpdateItem("Installing "+rel.Version+"...", false)
	ctx, cancel := context.WithTimeout(context.Background(), installTimeout)
	defer cancel()
	if err := d.app.Updater.DownloadAndInstall(ctx); err != nil {
		return err
	}
	staged := d.app.Updater.DownloadedPath()
	if err := shell.VerifyBundle(ctx, shell.RunCommand, staged, d.updates.requirement, bundleID, rel.Version); err != nil {
		// The staged copy sits in a wails-update-* folder next to the app.
		if dir := filepath.Dir(staged); strings.HasPrefix(filepath.Base(dir), "wails-update-") {
			_ = os.RemoveAll(dir)
		}
		return err
	}
	// The next launch reads this to tell a failed swap from a good one.
	d.changeSettings(func(s *shell.Settings) { s.PendingUpdate = rel.Version })
	if err := d.app.Updater.Restart(ctx); err != nil {
		return fmt.Errorf("restart: %w", err)
	}
	return nil
}

func (d *desktop) setUpdateItem(label string, enabled bool) {
	if d.updates.item != nil {
		d.updates.item.SetLabel(label).SetEnabled(enabled)
	}
}

// desktopState is what Settings > Desktop app shows.
type desktopState struct {
	Version        string `json:"version"`
	NativeTitleBar bool   `json:"nativeTitleBar"`
	Updates        bool   `json:"updates"`
	AutoUpdate     bool   `json:"autoUpdate"`
	// DownloadSealed says the app takes download-sealed messages. Always
	// true here. Older apps leave it out.
	DownloadSealed bool `json:"downloadSealed"`
}

// pushState sends app settings to the UI as a tmuxde:desktop-state event.
// The UI asks with a state message after the window runtime is ready, so
// the script runs at once.
func (d *desktop) pushState() {
	d.mu.Lock()
	s := desktopState{
		Version:        version,
		NativeTitleBar: d.settings.NativeTitleBar,
		Updates:        d.canUpdate(),
		AutoUpdate:     d.settings.AutoUpdate,
		DownloadSealed: true,
	}
	w := d.window
	d.mu.Unlock()
	data, err := json.Marshal(s)
	if err != nil || w == nil {
		return
	}
	w.ExecJS(`window.dispatchEvent(new CustomEvent("tmuxde:desktop-state",{detail:` + string(data) + `}))`)
}

// changeSettings edits the settings under the lock and saves them.
func (d *desktop) changeSettings(edit func(*shell.Settings)) {
	d.editSettings(func(s *shell.Settings) bool {
		edit(s)
		return true
	})
}

// editSettings edits the settings under the lock and saves them when edit
// reports a change.
func (d *desktop) editSettings(edit func(*shell.Settings) bool) {
	d.mu.Lock()
	changed := edit(&d.settings)
	settings := d.settings
	settings.Window = d.size
	d.mu.Unlock()
	if !changed {
		return
	}
	if !settings.Window.Usable() {
		settings.Window = nil
	}
	if err := shell.SaveSettings(d.path, settings); err != nil {
		log.Printf("settings: %v", err)
	}
}

// ask shows a question and waits for a button. The first button is the
// default and the last one cancels. Call it off the main thread.
func (d *desktop) ask(title, message string, labels ...string) string {
	choice := make(chan string, 1)
	dialog := d.app.Dialog.Question().SetTitle(title).SetMessage(message)
	for i, label := range labels {
		button := dialog.AddButton(label).OnClick(func() { choice <- label })
		if i == 0 {
			dialog.SetDefaultButton(button)
		}
		if i == len(labels)-1 {
			dialog.SetCancelButton(button)
		}
	}
	dialog.Show()
	return <-choice
}

func (d *desktop) info(title, message string) {
	d.app.Dialog.Info().SetTitle(title).SetMessage(message).Show()
}

func (d *desktop) warn(title, message string) {
	d.app.Dialog.Warning().SetTitle(title).SetMessage(message).Show()
}
