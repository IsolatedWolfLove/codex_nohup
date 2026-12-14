//go:build !android

package main

import (
	"errors"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

var nativeAlerts struct {
	sync.Mutex
	service *notifications.NotificationService
	window  *application.WebviewWindow
}

// Start lazily. A missing desktop notification daemon must not prevent SSH startup.
func (a *App) NotifyTerminal(id, title, body, sound string) error {
	nativeAlerts.Lock()
	defer nativeAlerts.Unlock()
	if nativeAlerts.service == nil {
		n := notifications.New()
		if err := n.ServiceStartup(a.ctx, application.ServiceOptions{}); err != nil {
			return err
		}
		n.OnNotificationResponse(func(result notifications.NotificationResult) {
			if result.Error != nil || result.Response.ActionIdentifier != notifications.DefaultActionIdentifier {
				return
			}
			w := nativeAlerts.window
			w.Show()
			w.UnMinimise()
			w.Focus()
			a.emit("ai:open", result.Response.ID)
		})
		nativeAlerts.service = n
	}
	opts := notifications.NotificationOptions{ID: id, Title: title, Body: body, ThreadID: id}
	if sound == "silent" {
		opts.Sound = &notifications.NotificationSound{Silent: true}
	}
	if sound == "message" {
		opts.Sound = &notifications.NotificationSound{Name: "message-new-instant"}
		if runtime.GOOS == "windows" {
			opts.Sound.Name = "IM"
		}
	}
	return nativeAlerts.service.SendNotification(opts)
}

func closeNativeAlerts() {
	nativeAlerts.Lock()
	defer nativeAlerts.Unlock()
	if nativeAlerts.service != nil {
		_ = nativeAlerts.service.ServiceShutdown()
		nativeAlerts.service = nil
	}
}

type dropUpdate struct {
	ID      string   `json:"id"`
	Request string   `json:"request"`
	File    string   `json:"file"`
	Number  int      `json:"number"`
	Count   int      `json:"count"`
	Size    int64    `json:"size"`
	Sent    int64    `json:"sent"`
	Paths   []string `json:"paths,omitempty"`
	Error   string   `json:"error,omitempty"`
	Done    bool     `json:"done"`
}

func (a *App) bindFileDrop(w *application.WebviewWindow) {
	w.OnWindowEvent(events.Common.WindowFilesDropped, func(e *application.WindowEvent) {
		target := e.Context().DropTargetDetails()
		if target == nil || !strings.HasPrefix(target.ElementID, "drop-") {
			return
		}
		files := append([]string(nil), e.Context().DroppedFiles()...)
		id := strings.TrimPrefix(target.ElementID, "drop-")
		if len(files) == 0 {
			return
		}
		go a.dropFiles(id, files)
	})
}

func (a *App) dropFiles(id string, files []string) {
	event := dropUpdate{ID: id, Request: uuid.NewString(), Count: len(files)}
	send := func() {
		update := event
		if !update.Done {
			update.Paths = nil
		}
		a.emit("terminal:drop", update)
	}
	defer func() { event.Done = true; send() }()
	c, tid, err := a.terminalClient(id)
	if err != nil {
		event.Error = err.Error()
		return
	}
	ctx, done, err := a.beginFileOperation(event.Request)
	if err != nil {
		event.Error = err.Error()
		return
	}
	defer done()
	for i, file := range files {
		event.File = filepath.Base(file)
		event.Number = i + 1
		event.Sent = 0
		event.Size = 0
		send()
		path, err := c.DropFile(ctx, tid, file, func(transferred, total int64, _ float64) {
			event.Sent = transferred
			event.Size = total
			send()
		})
		if ctx.Err() != nil {
			event.Error = "已取消上传"
			return
		}
		if err == nil && path == "" {
			err = errors.New("文件路径为空")
		}
		if err != nil {
			event.Error = err.Error()
			return
		}
		event.Paths = append(event.Paths, path)
	}
}
