package sshclient

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/google/uuid"
)

// Dropped files are selected by the native window, never by a renderer-provided path.
func (c *Client) DropFile(ctx context.Context, tid, local string, progress func(int64, int64, float64)) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	term := c.getTerminal(tid)
	if term == nil {
		return "", errors.New("目标终端已关闭")
	}
	conn, err := c.current()
	if err != nil {
		return "", err
	}
	if strings.IndexFunc(local, unicode.IsControl) >= 0 || !filepath.IsAbs(local) {
		return "", errors.New("文件路径无效或含控制字符")
	}
	info, err := os.Lstat(local)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("请拖入普通文件，不支持文件夹或符号链接")
	}
	if conn.local {
		return local, nil
	}
	source, err := os.Open(local)
	if err != nil {
		return "", err
	}
	defer source.Close()
	opened, err := source.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(info, opened) {
		return "", errors.New("无法读取普通文件")
	}
	if err = ctx.Err(); err != nil {
		return "", err
	}
	// Use a private directory per upload to retain the original name without collisions.
	suffix := uuid.NewString()
	c.writingTemp.Store(suffix, true)
	defer c.writingTemp.Delete(suffix)
	cmd := "umask 077; d=\"$HOME/.local/share/nohop-codex/uploads/" + suffix + "\"; mkdir -p \"$d\" && printf '%s' \"$d\""
	if conn.info.Platform == "windows" {
		cmd = psCommand("$p=Join-Path $env:LOCALAPPDATA 'NohopCodex\\uploads\\" + suffix + "'; New-Item -ItemType Directory -Force -Path $p | Out-Null; [Console]::Out.Write($p)")
	}
	result, err := checked(execCommandContext(ctx, conn.client, cmd))
	if err != nil {
		return "", err
	}
	dir := strings.TrimSpace(result.stdout)
	if dir == "" || strings.IndexFunc(dir, unicode.IsControl) >= 0 {
		return "", errors.New("无法获取上传目录")
	}
	validate := func() error {
		if now, _ := c.current(); now != conn || c.getTerminal(tid) != term {
			return errors.New("原连接已关闭")
		}
		now, err := source.Stat()
		if err != nil || now.Size() != opened.Size() || !now.ModTime().Equal(opened.ModTime()) {
			return errors.New("上传期间本地文件已变化，请重试")
		}
		return nil
	}
	if err := validate(); err != nil {
		return "", err
	}
	return conn.uploadFile(ctx, dir, filepath.Base(local), source, opened.Size(), progress, validate)
}
