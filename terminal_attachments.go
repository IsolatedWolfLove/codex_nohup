package main

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"unicode"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// Only an opaque token and display metadata leave Go. A token is tied to the
// original terminal ID, which changes on every attach, including reconnection.
type terminalAttachment struct {
	terminal string
	path     string
	info     os.FileInfo
	busy     atomic.Bool
}

func (a *App) SelectTerminalFiles(id string) ([]UploadChoice, error) {
	c, tid, err := a.terminalClient(id)
	if err != nil || !c.HasTerminal(tid) {
		return nil, errors.New("请选择已连接的终端")
	}
	paths, err := application.Get().Dialog.OpenFile().SetTitle("选择要发给 AI 的文件").PromptForMultipleSelection()
	if err != nil {
		a.removeAttachmentCopies(paths)
		return nil, err
	}
	choices, err := a.registerAttachments(id, paths)
	if err != nil {
		a.removeAttachmentCopies(paths)
		return nil, err
	}
	if !c.HasTerminal(tid) {
		a.clearAttachments(id)
		return nil, errors.New("原终端已关闭，请重新选择")
	}
	return choices, nil
}

func (a *App) registerAttachments(id string, paths []string) ([]UploadChoice, error) {
	items := make([]*terminalAttachment, 0, len(paths))
	for _, path := range paths {
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || !filepath.IsAbs(path) ||
			strings.IndexFunc(path, unicode.IsControl) >= 0 || strings.ContainsAny(info.Name(), "/\\") {
			return nil, errors.New("请选择可读取的普通文件，不支持文件夹、符号链接或无效文件名")
		}
		items = append(items, &terminalAttachment{terminal: id, path: path, info: info})
	}
	choices := make([]UploadChoice, 0, len(items))
	for _, item := range items {
		token := uuid.NewString()
		a.attachments.Store(token, item)
		choices = append(choices, UploadChoice{ID: token, Name: item.info.Name(), Size: item.info.Size()})
	}
	return choices, nil
}

func (a *App) UploadTerminalFile(id, token, requestID string) (string, error) {
	v, ok := a.attachments.Load(token)
	if !ok || v.(*terminalAttachment).terminal != id {
		return "", errors.New("所选文件已失效，请重新选择")
	}
	item := v.(*terminalAttachment)
	if !item.busy.CompareAndSwap(false, true) {
		return "", errors.New("此文件正在上传")
	}
	defer item.busy.Store(false)
	ctx, finish, err := a.beginFileOperation(requestID)
	if err != nil {
		return "", err
	}
	defer finish()
	c, tid, err := a.terminalClient(id)
	if err != nil {
		return "", err
	}
	path, err := c.AttachFile(ctx, tid, item.path, item.info, a.attachmentProgress(requestID))
	if err == nil {
		a.ReleaseTerminalFiles([]string{token})
	}
	return path, err
}

// Desktop selections are the user's originals. Only remove private Android
// picker copies, using the same root and symlink checks as queued SFTP uploads.
func (a *App) removeAttachmentCopies(paths []string) {
	if runtime.GOOS != "android" || len(paths) == 0 {
		return
	}
	if root, err := a.downloadRoot(); err == nil {
		for _, path := range paths {
			removePickerCopy(root, path)
		}
	}
}

func (a *App) ReleaseTerminalFiles(tokens []string) {
	var paths []string
	for _, token := range tokens {
		if v, ok := a.attachments.LoadAndDelete(token); ok {
			paths = append(paths, v.(*terminalAttachment).path)
		}
	}
	a.removeAttachmentCopies(paths)
}

func (a *App) clearAttachments(terminal string) {
	var tokens []string
	a.attachments.Range(func(key, value any) bool {
		if terminal == "" || value.(*terminalAttachment).terminal == terminal {
			tokens = append(tokens, key.(string))
		}
		return true
	})
	a.ReleaseTerminalFiles(tokens)
}
