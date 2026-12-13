// Command tmuxde-desktop is the TmuxDE desktop app. It shows the UI of a
// TmuxDE server in a native window with the system webview. The UI stays on
// the server, so the app never drifts from the server version.
package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"tmuxde/desktop/internal/shell"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

// bundleID names the app for macOS, single instance and signing. Changing
// it after a release resets saved permissions such as the microphone.
const bundleID = "com.athennamind.tmuxde"

//go:embed start
var startFiles embed.FS

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

// Marks the user agent when the UI draws the title bar row itself. The UI
// reads it before first paint, in ui/public/theme-init.js.
const overlayMarker = " TitleBar/overlay"

// Marks the user agent of an app that takes download-sealed messages. Older
// apps lack it and drop that message, so the UI asks for an app update
// instead of sending it.
const sealedMarker = " Download/sealed"

type desktop struct {
	app    *application.App
	client *http.Client
	path   string
	// titleBar is the View menu checkbox. Nil off macOS.
	titleBar *application.MenuItem
	updates  updates

	mu sync.Mutex
	// window is the one app window. Switching the title bar replaces it.
	window *application.WebviewWindow
	// overlay says whether window hides its native title bar.
	overlay  bool
	windows  int
	settings shell.Settings
	// auto connects to the saved server on the first start page load.
	auto bool
	// size is the last window size seen, saved at exit.
	size *shell.Bounds
	// appearanceMu keeps appearance messages from applying at once.
	appearanceMu sync.Mutex
}

func run() error {
	path, err := shell.SettingsPath()
	if err != nil {
		return err
	}
	settings, err := shell.LoadSettings(path)
	if err != nil {
		log.Printf("settings: %v", err)
	}
	assets, err := fs.Sub(startFiles, "start")
	if err != nil {
		return err
	}
	d := &desktop{
		client:   shell.NewClient(),
		path:     path,
		settings: settings,
		auto:     settings.Server != "",
		size:     settings.Window,
	}
	d.app = application.New(application.Options{
		Name:        "TmuxDE",
		Description: "TmuxDE desktop app " + version,
		Assets: application.AssetOptions{
			Handler: shell.StartAssets(application.AssetFileServerFS(assets), d.appearance),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID:               bundleID,
			OnSecondInstanceLaunch: func(application.SecondInstanceData) { d.focus() },
		},
		RawMessageHandler: d.handle,
		OnShutdown:        d.saveSize,
	})
	d.setupUpdates()
	d.app.Menu.Set(d.menu())
	d.app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		go d.afterStart()
	})
	d.mu.Lock()
	overlay := d.wantsOverlay()
	d.mu.Unlock()
	d.openWindow(overlay, "/")
	return d.app.Run()
}

// current is the app window. Messages and dialogs use it.
func (d *desktop) current() *application.WebviewWindow {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.window
}

// openWindow makes a window at url and makes it current. The start page,
// at "/", reconnects to the saved server when auto is set.
func (d *desktop) openWindow(overlay bool, url string) *application.WebviewWindow {
	d.mu.Lock()
	d.windows++
	opts := d.windowOptions(d.windows, overlay, url)
	d.mu.Unlock()
	w := d.app.Window.NewWithOptions(opts)
	if overlay {
		centerWindowButtons(w)
	}
	w.OnWindowEvent(events.Common.WindowDidResize, func(*application.WindowEvent) {
		width, height := w.Size()
		d.mu.Lock()
		if d.window == w {
			d.size = &shell.Bounds{Width: width, Height: height}
		}
		d.mu.Unlock()
	})
	d.mu.Lock()
	d.window = w
	d.overlay = overlay
	d.mu.Unlock()
	return w
}

// windowOptions needs d.mu held.
func (d *desktop) windowOptions(n int, overlay bool, url string) application.WebviewWindowOptions {
	agent := "TmuxDE-Desktop/" + version + sealedMarker
	titleBar := application.MacTitleBarDefault
	if overlay {
		// Window buttons float over the UI, which leaves room for them.
		titleBar = application.MacTitleBarHidden
		agent += overlayMarker
	}
	opts := application.WebviewWindowOptions{
		Name:             fmt.Sprintf("main-%d", n),
		Title:            "TmuxDE",
		Width:            1280,
		Height:           820,
		MinWidth:         480,
		MinHeight:        320,
		URL:              url,
		BackgroundColour: application.NewRGB(shell.BackgroundRGB(d.settings.Appearance)),
		// Dictation needs the microphone. Navigation stays on the chosen
		// server, so no other page gets it.
		Permissions: map[application.PermissionType]application.Permission{
			application.PermissionMicrophone:  application.PermissionAllow,
			application.PermissionCamera:      application.PermissionDeny,
			application.PermissionGeolocation: application.PermissionDeny,
		},
		Mac: application.MacWindow{
			// Only the start page takes the saved one, and never in system
			// mode, so the webview follows the system.
			Appearance:  application.MacAppearanceType(shell.WindowAppearanceName(d.settings.Appearance, url)),
			TabbingMode: application.MacWindowTabbingModeDisallowed,
			TitleBar:    titleBar,
			WebviewPreferences: application.MacWebviewPreferences{
				// The UI looks for this to free browser shortcuts and route
				// links and downloads through the bridge.
				ApplicationNameForUserAgent: agent,
			},
		},
	}
	if d.size.Usable() {
		opts.Width, opts.Height = d.size.Width, d.size.Height
	}
	return opts
}

// wantsOverlay needs d.mu held. Only macOS has the hidden title bar, and a
// server UI must support it too, see connect.
func (d *desktop) wantsOverlay() bool {
	return runtime.GOOS == "darwin" && !d.settings.NativeTitleBar
}

// setNativeTitleBar saves the choice and swaps the window, because the
// title bar style and the user agent are fixed when a webview is created.
// tmux sessions keep running; the new window reconnects to the server.
func (d *desktop) setNativeTitleBar(native bool) {
	if runtime.GOOS != "darwin" {
		return
	}
	d.mu.Lock()
	if d.settings.NativeTitleBar == native {
		d.mu.Unlock()
		return
	}
	d.settings.NativeTitleBar = native
	d.auto = d.settings.Server != ""
	settings := d.settings
	settings.Window = d.size
	overlay := d.wantsOverlay()
	old := d.window
	d.mu.Unlock()
	if d.titleBar != nil {
		d.titleBar.SetChecked(native)
	}
	if err := shell.SaveSettings(d.path, settings); err != nil {
		log.Printf("settings: %v", err)
	}
	d.replaceWindow(old, overlay, "/")
}

// replaceWindow opens the new window before closing old, so the app never
// runs out of windows and quits. On macOS a cgo window stays hidden until its
// page loads, and closing old while the new one is hidden leaves no visible
// window, which quits the app. So the new window shows first; its background
// colour covers the load.
func (d *desktop) replaceWindow(old *application.WebviewWindow, overlay bool, url string) {
	d.openWindow(overlay, url).Show()
	if old != nil {
		old.Close()
	}
}

// menu keeps browser style keys free. Cmd+W, Cmd+T and Cmd+N reach the UI.
// The webview sees key equivalents before the menu, so these accelerators
// only act when the UI leaves a key alone.
func (d *desktop) menu() *application.Menu {
	m := d.app.NewMenu()
	mac := runtime.GOOS == "darwin"
	if mac {
		d.appMenu(m)
	}
	server := m.AddSubmenu("Server")
	server.Add("Change Server...").OnClick(func(*application.Context) { d.showStart() })
	reload := server.Add("Reload").OnClick(func(*application.Context) { d.current().Reload() })
	if mac {
		reload.SetAccelerator("CmdOrCtrl+R")
	}
	server.Add("Open in Browser").OnClick(func(*application.Context) {
		if s := d.server(); s != "" {
			d.openExternal(s)
		}
	})
	if !mac {
		server.AddSeparator()
		server.AddRole(application.Quit)
	}
	m.AddRole(application.EditMenu)
	view := m.AddSubmenu("View")
	if mac {
		view.AddRole(application.ResetZoom)
		view.AddRole(application.ZoomIn)
		view.AddRole(application.ZoomOut)
		view.AddSeparator()
		d.mu.Lock()
		native := d.settings.NativeTitleBar
		d.mu.Unlock()
		d.titleBar = view.AddCheckbox("Show Title Bar", native).OnClick(func(ctx *application.Context) {
			d.setNativeTitleBar(ctx.ClickedMenuItem().Checked())
		})
	}
	view.AddRole(application.ToggleFullscreen)
	window := m.AddSubmenu("Window")
	window.AddRole(application.Minimise)
	window.AddRole(application.Zoom)
	if mac {
		window.AddSeparator()
		window.AddRole(application.Front)
	}
	return m
}

// appMenu is the standard macOS app menu plus Check for Updates.
func (d *desktop) appMenu(m *application.Menu) {
	app := m.AddSubmenu("TmuxDE")
	app.AddRole(application.About)
	if d.canUpdate() {
		d.updates.item = app.Add(checkLabel).OnClick(func(*application.Context) {
			go d.checkForUpdates(true)
		})
	}
	app.AddSeparator()
	app.AddRole(application.ServicesMenu)
	app.AddSeparator()
	app.AddRole(application.Hide)
	app.AddRole(application.HideOthers)
	app.AddRole(application.UnHide)
	app.AddSeparator()
	app.AddRole(application.Quit)
}

func (d *desktop) server() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.settings.Server
}

// handle receives every page message that is not a Wails one. Work runs
// off the Wails message loop because dialogs and downloads block.
func (d *desktop) handle(_ application.Window, raw string, origin *application.OriginInfo) {
	if origin == nil {
		return
	}
	server := d.server()
	from := shell.SenderOf(origin.Origin, origin.IsMainFrame, server)
	m, ok, err := shell.ParseMessage(raw, from, server)
	if !ok {
		return
	}
	if err != nil {
		log.Printf("bridge: %v", err)
		if errors.Is(err, shell.ErrPlainDownload) {
			go d.fail("Download failed", err)
		}
		return
	}
	go d.dispatch(m)
}

func (d *desktop) dispatch(m shell.Message) {
	switch m.Type {
	case shell.TypeHello:
		d.mu.Lock()
		auto := d.auto
		d.auto = false
		server := d.settings.Server
		d.mu.Unlock()
		if auto {
			d.connect(server)
			return
		}
		d.startState(startState{Server: server})
	case shell.TypeConnect:
		d.connect(m.Server)
	case shell.TypeOpen:
		d.openExternal(m.URL)
	case shell.TypeDownloadSealed:
		d.downloadSealed(m)
	case shell.TypeTitleBar:
		d.setNativeTitleBar(m.Native)
	case shell.TypeChangeServer:
		d.showStart()
	case shell.TypeState:
		d.pushState()
	case shell.TypeAutoUpdate:
		d.setAutoUpdate(m.Enabled)
	case shell.TypeCheckUpdate:
		d.checkForUpdates(true)
	case shell.TypeAppearance:
		d.setAppearance(*m.Appearance)
	case shell.TypeSave:
		dest := d.chooseFile(m.Name)
		if dest == "" {
			return
		}
		if err := shell.SaveText(dest, m.Text); err != nil {
			d.fail("Save failed", err)
		}
	}
}

// appearance is the saved theme, for the start page stylesheet.
func (d *desktop) appearance() *shell.Appearance {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.settings.Appearance
}

// setAppearance makes the window follow the theme the server UI shows and
// keeps it for the next launch. The file is written only when the theme
// changed. The UI sends at most about five a second while a colour picker
// drags.
func (d *desktop) setAppearance(a shell.Appearance) {
	d.appearanceMu.Lock()
	defer d.appearanceMu.Unlock()
	d.mu.Lock()
	w := d.window
	d.mu.Unlock()
	if w != nil {
		w.SetBackgroundColour(application.NewRGB(shell.BackgroundRGB(&a)))
		setWindowAppearance(w, shell.MacAppearanceName(&a))
	}
	d.editSettings(func(s *shell.Settings) bool { return s.SetAppearance(a) })
}

// connect checks the server, then leaves the start page for it. A failed
// check stays on the start page with the reason.
func (d *desktop) connect(raw string) {
	server, err := shell.NormalizeServer(raw)
	if err != nil {
		d.startState(startState{Server: raw, Error: err.Error()})
		return
	}
	d.startState(startState{Server: server, Connecting: true})
	if err := shell.Probe(context.Background(), d.client, server); err != nil {
		d.startState(startState{Server: server, Error: "could not reach the server: " + err.Error()})
		return
	}
	d.mu.Lock()
	want := d.wantsOverlay()
	d.mu.Unlock()
	overlay := want && shell.SupportsOverlayTitleBar(context.Background(), d.client, server)
	d.mu.Lock()
	d.settings.Server = server
	settings := d.settings
	old, same := d.window, d.overlay == overlay
	d.mu.Unlock()
	if err := shell.SaveSettings(d.path, settings); err != nil {
		log.Printf("settings: %v", err)
	}
	if same {
		// The start page's appearance goes, so a server older than the
		// appearance message follows the system. Newer ones set it again.
		setWindowAppearance(old, "")
		old.SetURL(server + "/")
		return
	}
	// The window style must match what this server's UI can draw.
	d.replaceWindow(old, overlay, server+"/")
}

func (d *desktop) showStart() {
	d.mu.Lock()
	d.auto = false
	want, old, same := d.wantsOverlay(), d.window, d.overlay == d.wantsOverlay()
	d.mu.Unlock()
	if same {
		old.SetURL("/")
		return
	}
	d.replaceWindow(old, want, "/")
}

// startState is what the start page shows.
type startState struct {
	Server     string `json:"server"`
	Version    string `json:"version"`
	Connecting bool   `json:"connecting"`
	Error      string `json:"error,omitempty"`
}

// startState runs only a function the start page defines, so a server page
// that happens to be loaded ignores it.
func (d *desktop) startState(s startState) {
	s.Version = version
	data, err := json.Marshal(s)
	if err != nil {
		return
	}
	d.current().ExecJS("window.tmuxdeStart && window.tmuxdeStart(" + string(data) + ")")
}

func (d *desktop) openExternal(url string) {
	if err := d.app.Browser.OpenURL(url); err != nil {
		log.Printf("open %s: %v", url, err)
	}
}

func (d *desktop) chooseFile(name string) string {
	dialog := d.app.Dialog.SaveFile().
		SetFilename(name).
		CanCreateDirectories(true).
		AttachToWindow(d.current())
	if home, err := os.UserHomeDir(); err == nil {
		dialog.SetDirectory(filepath.Join(home, "Downloads"))
	}
	dest, err := dialog.PromptForSingleSelection()
	if err != nil {
		d.fail("Save failed", err)
		return ""
	}
	return dest
}

// downloadSealed asks where to save, then fetches, opens and saves the
// file. The page then gets a tmuxde:desktop-download event with the file ID
// and how it ended, so it can release the file ID.
func (d *desktop) downloadSealed(m shell.Message) {
	server := d.server()
	dest := d.chooseFile(m.Name)
	if dest == "" {
		d.downloadDone(server, m.FileID, "cancelled")
		return
	}
	if err := shell.DownloadSealed(context.Background(), d.client, m.URL, dest, *m.Sealed); err != nil {
		d.downloadDone(server, m.FileID, "failed")
		d.fail("Download failed", err)
		return
	}
	d.downloadDone(server, m.FileID, "saved")
}

// downloadDone sends the end of a download to the page, unless the window
// moved to another server meanwhile.
func (d *desktop) downloadDone(server, fileID, status string) {
	w := d.current()
	if w == nil || d.server() != server {
		return
	}
	data, err := json.Marshal(downloadEvent{FileID: fileID, Status: status})
	if err != nil {
		return
	}
	w.ExecJS(`window.dispatchEvent(new CustomEvent("tmuxde:desktop-download",{detail:` + string(data) + `}))`)
}

// downloadEvent is the detail of a tmuxde:desktop-download event. Status is
// "saved", "failed" or "cancelled".
type downloadEvent struct {
	FileID string `json:"fileId"`
	Status string `json:"status"`
}

func (d *desktop) fail(title string, err error) {
	d.app.Dialog.Error().SetTitle(title).SetMessage(err.Error()).Show()
}

func (d *desktop) focus() {
	w := d.current()
	if w == nil {
		return
	}
	w.Restore()
	w.Show()
	w.Focus()
}

func (d *desktop) saveSize() {
	d.changeSettings(func(*shell.Settings) {})
}
