//go:build darwin

package main

import (
	"github.com/ebitengine/purego/objc"
	"github.com/wailsapp/wails/v3/pkg/application"
)

var (
	selAppearanceNamed = objc.RegisterName("appearanceNamed:")
	selSetAppearance   = objc.RegisterName("setAppearance:")
)

// setWindowAppearance sets the NSAppearance of the window, so its title
// bar, sheets and menus follow the theme without a new window. An empty
// name clears it and the window follows the system again. System mode must
// clear it: the webview reports prefers-color-scheme from the appearance of
// its view, so a pinned one would freeze the scheme. Runs on the main
// thread and waits for it.
func setWindowAppearance(w *application.WebviewWindow, name string) {
	application.InvokeSync(func() {
		window := objc.ID(uintptr(w.NativeWindow()))
		if window == 0 {
			return
		}
		var appearance objc.ID
		if name != "" {
			nsName := objc.ID(objc.GetClass("NSString")).Send(selString, name)
			appearance = objc.ID(objc.GetClass("NSAppearance")).Send(selAppearanceNamed, nsName)
			if appearance == 0 {
				return
			}
		}
		window.Send(selSetAppearance, appearance)
	})
}
