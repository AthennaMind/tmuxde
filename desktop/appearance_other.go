//go:build !darwin

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// setWindowAppearance does nothing here. Only macOS windows take a named
// appearance.
func setWindowAppearance(*application.WebviewWindow, string) {}
