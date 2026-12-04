//go:build !darwin

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// centerWindowButtons does nothing here. Only macOS hides its title bar.
func centerWindowButtons(*application.WebviewWindow) {}
