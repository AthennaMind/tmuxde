//go:build darwin

package main

import (
	"math"
	"sync"

	"github.com/ebitengine/purego/objc"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// barHeight is the UI title bar row in points. It must match
// --window-controls-height for the desktop app in ui/src/app/globals.css.
const barHeight = 44

// fullScreenMask is NSWindowStyleMaskFullScreen. Full screen windows keep
// the AppKit layout.
const fullScreenMask = 1 << 14

// relayout lists the window notifications after which AppKit may lay the
// title bar out again and put the buttons back at the top.
var relayout = []string{
	"NSWindowDidResizeNotification",
	"NSWindowDidExitFullScreenNotification",
	"NSWindowDidBecomeKeyNotification",
	"NSWindowDidResignKeyNotification",
	"NSWindowDidChangeBackingPropertiesNotification",
}

type point struct{ X, Y float64 }

type size struct{ Width, Height float64 }

type rect struct {
	Origin point
	Size   size
}

var (
	selAddObserver    = objc.RegisterName("addObserverForName:object:queue:usingBlock:")
	selDefaultCenter  = objc.RegisterName("defaultCenter")
	selFrame          = objc.RegisterName("frame")
	selIsKindOfClass  = objc.RegisterName("isKindOfClass:")
	selObject         = objc.RegisterName("object")
	selRelease        = objc.RegisterName("release")
	selRemoveObserver = objc.RegisterName("removeObserver:")
	selRetain         = objc.RegisterName("retain")
	selSetFrame       = objc.RegisterName("setFrame:")
	selSetFrameOrigin = objc.RegisterName("setFrameOrigin:")
	selStandardButton = objc.RegisterName("standardWindowButton:")
	selString         = objc.RegisterName("stringWithUTF8String:")
	selStyleMask      = objc.RegisterName("styleMask")
	selSuperview      = objc.RegisterName("superview")
)

// centerWindowButtons moves the close, minimise and zoom buttons of a window
// without its native title bar to the middle of the UI title bar row, like
// a browser does with its tab strip. AppKit keeps them 28 points high
// otherwise, above the middle of the taller row.
//
// The native window exists only once Wails runs it, so the first of these
// events installs the observers.
func centerWindowButtons(w *application.WebviewWindow) {
	var mu sync.Mutex
	done := false
	install := func(*application.WindowEvent) {
		application.InvokeAsync(func() {
			mu.Lock()
			defer mu.Unlock()
			if done {
				return
			}
			window := objc.ID(uintptr(w.NativeWindow()))
			if window == 0 {
				return
			}
			done = true
			watchButtons(window)
		})
	}
	w.OnWindowEvent(events.Mac.WebViewDidStartProvisionalNavigation, install)
	w.OnWindowEvent(events.Mac.WebViewDidFinishNavigation, install)
	w.OnWindowEvent(events.Common.WindowShow, install)
}

// watchButtons places the buttons now and again after every relayout
// notification. Observers run on the main thread as AppKit posts them, so
// a live resize never shows the buttons at the top. They go away when the
// window closes, before AppKit can reuse its address for another window.
// Runs on the main thread.
func watchButtons(window objc.ID) {
	center := objc.ID(objc.GetClass("NSNotificationCenter")).Send(selDefaultCenter)
	nsString := objc.ID(objc.GetClass("NSString"))
	var tokens []objc.ID
	observe := func(name string, block objc.Block) {
		token := center.Send(selAddObserver, nsString.Send(selString, name), window, objc.ID(0), block)
		tokens = append(tokens, token.Send(selRetain))
	}
	place := objc.NewBlock(func(_ objc.Block, note objc.ID) {
		placeButtons(note.Send(selObject))
	})
	for _, name := range relayout {
		observe(name, place)
	}
	place.Release()
	unwatch := objc.NewBlock(func(objc.Block, objc.ID) {
		for _, token := range tokens {
			center.Send(selRemoveObserver, token)
			token.Send(selRelease)
		}
		tokens = nil
	})
	observe("NSWindowWillCloseNotification", unwatch)
	unwatch.Release()
	placeButtons(window)
}

// placeButtons centers the buttons in a barHeight square at the left of the
// title bar, keeping the AppKit spacing between them. It grows the title bar
// container to the row height first, as Electron does for
// trafficLightPosition, since the buttons live inside it. A missing view
// leaves the AppKit layout alone. Runs on the main thread.
func placeButtons(window objc.ID) {
	if window == 0 || objc.Send[uint](window, selStyleMask)&fullScreenMask != 0 {
		return
	}
	buttons := [3]objc.ID{}
	for i := range buttons {
		buttons[i] = window.Send(selStandardButton, uint(i))
		if buttons[i] == 0 {
			return
		}
	}
	container := buttons[0].Send(selSuperview).Send(selSuperview)
	containerClass := objc.GetClass("NSTitlebarContainerView")
	if container == 0 || containerClass == 0 || !objc.Send[bool](container, selIsKindOfClass, containerClass) {
		return
	}
	bar := objc.Send[rect](container, selFrame)
	bar.Size.Height = barHeight
	bar.Origin.Y = objc.Send[rect](window, selFrame).Size.Height - barHeight
	container.Send(selSetFrame, bar)

	first := objc.Send[rect](buttons[0], selFrame)
	step := objc.Send[rect](buttons[1], selFrame).Origin.X - first.Origin.X
	x := math.Round((barHeight - first.Size.Width) / 2)
	y := math.Round((barHeight - first.Size.Height) / 2)
	for i, button := range buttons {
		button.Send(selSetFrameOrigin, point{X: x + float64(i)*step, Y: y})
	}
}
