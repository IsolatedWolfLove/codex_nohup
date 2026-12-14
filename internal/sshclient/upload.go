package sshclient

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image/jpeg"
	"io"
	"net/http"
	"os"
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
	return c.uploadTerminalImage(ctx, tid, data, nil, progress)
}

// UploadTerminalPhoto accepts only JPEGs prepared by the Android camera bridge.
// Never accept an arbitrary local file path from the renderer.
func (c *Client) UploadTerminalPhoto(ctx context.Context, tid, dir, photoID string, progress func(int64, int64, float64)) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if tid == "" || !temporaryID(photoID) {
		return "", errors.New("无效的拍照请求")
	}
	file, err := os.OpenInRoot(dir, photoID+".jpg")
	if err != nil {
		return "", errors.New("照片已失效，请重新拍照")
	}
	defer file.Close()
	return c.uploadTerminalImage(ctx, tid, "", file, progress)
}

func (c *Client) uploadTerminalImage(ctx context.Context, tid, data string, photo *os.File, progress func(int64, int64, float64)) (string, error) {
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
		if photo != nil {
			return "", errors.New("拍照上传需要远程终端")
		}
		return saveLocalImage(data)
	}
	var source io.Reader
	var size int64
	var ext string
	if photo != nil {
		info, err := photo.Stat()
		if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxImageBytes {
			return "", errors.New("照片无效或超过 20 MiB，请重新拍照")
		}
		if _, err := jpeg.DecodeConfig(photo); err != nil {
			return "", errors.New("照片不是有效的 JPEG，请重新拍照")
		}
		source, size, ext = io.NewSectionReader(photo, 0, info.Size()), info.Size(), ".jpg"
	} else {
		content, extension, err := decodeImage(data)
		if err != nil {
			return "", err
		}
		source, size, ext = bytes.NewReader(content), int64(len(content)), extension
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
		return "", errors.New("无法确定图片目录")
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
	return conn.createUpload(ctx, ftp, path, source, size, progress, true, validate)
}
