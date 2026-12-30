//go:build !android

package main

import (
	"context"
	"embed"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"log"
	"runtime"
)

//go:embed all:out/renderer
var assets embed.FS

//go:embed resources/agent/nohop-agent-windows-amd64.exe
var windowsAgent []byte

//go:embed resources/appicon-256.png
var appIcon []byte

func main() {
	backend := newApp()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	backend.startup(ctx)
	app := application.New(application.Options{
		Icon:     appIcon,
		Name:     "Nohop Codex",
		Services: []application.Service{application.NewService(backend)},
		Assets:   application.AssetOptions{Handler: application.AssetFileServerFS(assets)},
	})
	app.OnShutdown(func() { cancel(); closeNativeAlerts(); backend.shutdown(ctx) })
	mainWindow := app.Window.NewWithOptions(application.WebviewWindowOptions{
		EnableFileDrop: true,
		Linux:          application.LinuxWindow{Icon: appIcon},
		Name:           "workspace", Title: "Nohop Codex", Width: 1180, Height: 760,
		MinWidth: 820, MinHeight: 560, Frameless: true,
		BackgroundColour: application.NewRGB(11, 15, 20), URL: "/",
	})
	nativeAlerts.window = mainWindow
	if runtime.GOOS == "windows" {
		// WebView2 can reserve Ctrl+Tab before the page receives keydown.
		mainWindow.RegisterKeyBinding("Ctrl+Tab", func(window application.Window) {
			window.EmitEvent("workspace:previous-tab")
		})
	}
	backend.bindFileDrop(mainWindow)
	mainWindow.OnWindowEvent(events.Common.WindowClosing, func(_ *application.WindowEvent) { app.Quit() })
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
