package sshclient

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"

	"github.com/google/uuid"
)

const maxImageBytes = 20 * 1024 * 1024

func decodeImage(data string) ([]byte, string, error) {
	if len(data) > base64.StdEncoding.EncodedLen(maxImageBytes) {
		return nil, "", errors.New("截图不能超过 20 MiB")
	}
	content, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return nil, "", errors.New("图片编码无效")
	}
	if len(content) > maxImageBytes {
		return nil, "", errors.New("截图不能超过 20 MiB")
	}
	extension := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}[http.DetectContentType(content)]
	if extension == "" {
		return nil, "", errors.New("仅支持 PNG、JPEG、GIF 和 WebP 图片")
	}
	return content, extension, nil
}

// UploadImage stores screenshots on the selected host without executing pasted text.
func (c *Client) UploadImage(data string) (string, error) {
	return c.UploadTerminalImage(context.Background(), "", data, nil)
}

func (c *Client) UploadTerminalImage(ctx context.Context, tid, data string, progress func(int64, int64, float64)) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	conn, err := c.current()
	if err != nil {
		return "", err
	}
	term := c.getTerminal(tid)
	validate := func() error {
		if now, _ := c.current(); now != conn || (tid != "" && (term == nil || c.getTerminal(tid) != term)) {
			return errors.New("原终端已关闭")
		}
		return ctx.Err()
	}
	if err := validate(); err != nil {
		return "", err
	}
	if conn.local {
		return saveLocalImage(data)
	}
	content, ext, err := decodeImage(data)
	if err != nil {
		return "", err
	}
	var dir string
	if conn.info.Platform == "windows" {
		result, e := checked(execCommandContext(ctx, conn.client, psCommand("$p=Join-Path $env:LOCALAPPDATA 'NohopCodex\\images'; New-Item -ItemType Directory -Force -Path $p | Out-Null; [Console]::Out.Write($p)")))
		if e != nil {
			return "", e
		}
		dir = strings.TrimSpace(result.stdout)
	} else {
		result, e := checked(execCommandContext(ctx, conn.client, `umask 077; mkdir -p "$HOME/.local/share/nohop-codex/images" && printf '%s' "$HOME/.local/share/nohop-codex/images"`))
		if e != nil {
			return "", e
		}
		dir = strings.TrimSpace(result.stdout)
	}
	if dir == "" || strings.ContainsAny(dir, "\r\n") {
		return "", errors.New("无法确定截图目录")
	}
	key := uuid.NewString()
	c.writingTemp.Store(key, true)
	defer c.writingTemp.Delete(key)
	path := strings.TrimRight(strings.ReplaceAll(dir, `\`, "/"), "/") + "/" + key + ext
	if err := validate(); err != nil {
		return "", err
	}
	ftp, _, err := conn.fileClient()
	if err != nil {
		return "", err
	}
	defer ftp.Close()
	stop := context.AfterFunc(ctx, func() { _ = ftp.Close() })
	defer stop()
	return conn.createUpload(ctx, ftp, path, bytes.NewReader(content), int64(len(content)), progress, true, validate)
}
