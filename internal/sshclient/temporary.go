package sshclient

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path"
	"sort"
	"strings"
	"sync"
	"unicode"

	"github.com/google/uuid"
	"github.com/pkg/sftp"
)

// A cleanup request is a selection from a fresh scan, never a list of paths to
// pass to DeleteFile. No recursive deletion, even for the per-drop directory.
type TemporaryFile struct {
	Kind     string `json:"kind"`
	Path     string `json:"path"`
	Size     int64  `json:"size"`
	Modified int64  `json:"modified"`
}

func temporaryID(name string) bool {
	id, err := uuid.Parse(name)
	return err == nil && id.Version() == 4 && id.Variant() == uuid.RFC4122 && id.String() == name
}

func realFolder(ftp *sftp.Client, dir string) (bool, error) {
	info, err := ftp.Lstat(dir)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return info.IsDir() && info.Mode()&os.ModeSymlink == 0, nil
}

func (c *Client) temporaryClient(ctx context.Context) (*sftp.Client, string, error) {
	conn, err := c.current()
	if err != nil {
		return nil, "", err
	}
	if conn.local {
		return nil, "", errors.New("请先连接 SSH 服务器")
	}
	command := `printf '%s' "$HOME"`
	children := []string{".local", "share", "nohop-codex"}
	windows := conn.info.Platform == "windows"
	if windows {
		command = psCommand(`[Console]::Out.Write($env:LOCALAPPDATA)`)
		children = []string{"NohopCodex"}
	}
	result, err := checked(conn.exec(ctx, command))
	if err != nil {
		return nil, "", err
	}
	root := result.stdout
	if windows {
		root = strings.ReplaceAll(root, `\`, "/")
	}
	if (!path.IsAbs(root) && !(windows && len(root) > 3 && root[1:3] == ":/")) ||
		strings.IndexFunc(root, unicode.IsControl) >= 0 || path.Clean(root) == "/" {
		return nil, "", errors.New("无法确定远端应用数据目录")
	}
	ftp, err := openChannel(ctx, conn, func() (*sftp.Client, error) { return sftp.NewClient(conn.client) })
	if err != nil {
		return nil, "", err
	}
	for _, name := range children {
		root = path.Join(root, name)
		ok, err := realFolder(ftp, root)
		if err != nil || !ok || ctx.Err() != nil {
			_ = ftp.Close()
			return nil, "", errors.Join(err, ctx.Err())
		}
	}
	return ftp, root, nil
}

func temporaryEntry(kind, file string, info os.FileInfo) TemporaryFile {
	return TemporaryFile{Kind: kind, Path: file, Size: info.Size(), Modified: info.ModTime().Unix()}
}

func (c *Client) scanTemporary(ctx context.Context, ftp *sftp.Client, root string) ([]TemporaryFile, error) {
	items := []TemporaryFile{}
	for _, kind := range []string{"images", "uploads"} {
		dir := path.Join(root, kind)
		ok, err := realFolder(ftp, dir)
		if err != nil {
			return nil, err
		}
		if !ok {
			continue
		}
		entries, err := ftp.ReadDir(dir)
		if err != nil {
			return nil, err
		}
		// One SFTP round-trip per UUID folder. Bound concurrency on large accounts.
		var wg sync.WaitGroup
		var mu sync.Mutex
		var readErr error
		slots := make(chan struct{}, 6)
		for _, entry := range entries {
			if ctx.Err() != nil {
				break
			}
			key := entry.Name()
			if kind == "images" {
				switch ext := path.Ext(key); ext {
				case ".png", ".jpg", ".gif", ".webp":
					key = strings.TrimSuffix(key, ext)
				default:
					continue
				}
			}
			if _, writing := c.writingTemp.Load(key); writing || !temporaryID(key) {
				continue
			}
			file := path.Join(dir, entry.Name())
			if kind == "images" {
				if entry.Mode().IsRegular() {
					items = append(items, temporaryEntry(kind, file, entry))
				}
				continue
			}
			if !entry.IsDir() || entry.Mode()&os.ModeSymlink != 0 {
				continue
			}
			slots <- struct{}{}
			wg.Go(func() {
				defer func() { <-slots }()
				children, err := ftp.ReadDir(file)
				mu.Lock()
				defer mu.Unlock()
				if err != nil && !os.IsNotExist(err) {
					readErr = err
					return
				}
				if len(children) != 1 || !children[0].Mode().IsRegular() {
					return
				}
				child := children[0].Name()
				if child == "" || child == "." || child == ".." || strings.ContainsAny(child, `/\`) || strings.IndexFunc(child, unicode.IsControl) >= 0 {
					return
				}
				items = append(items, temporaryEntry(kind, path.Join(file, child), children[0]))
			})
		}
		wg.Wait()
		if err := errors.Join(ctx.Err(), readErr); err != nil {
			return nil, err
		}
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].Modified == items[j].Modified {
			return items[i].Path < items[j].Path
		}
		return items[i].Modified > items[j].Modified
	})
	return items, nil
}

func (c *Client) ListTemporaryFiles(ctx context.Context) ([]TemporaryFile, error) {
	ftp, root, err := c.temporaryClient(ctx)
	if ftp == nil {
		return []TemporaryFile{}, err
	}
	defer ftp.Close()
	stop := context.AfterFunc(ctx, func() { _ = ftp.Close() })
	defer stop()
	return c.scanTemporary(ctx, ftp, root)
}

func (c *Client) CleanTemporaryFiles(ctx context.Context, selected []TemporaryFile) error {
	if len(selected) == 0 {
		return errors.New("请先选择临时文件")
	}
	ftp, root, err := c.temporaryClient(ctx)
	if err != nil {
		return err
	}
	changed := errors.New("临时文件已变化，请刷新后重新选择")
	if ftp == nil {
		return changed
	}
	defer ftp.Close()
	current, err := c.scanTemporary(ctx, ftp, root)
	if err != nil {
		return err
	}
	allowed := make(map[TemporaryFile]bool, len(current))
	for _, file := range current {
		allowed[file] = true
	}
	for _, file := range selected {
		if !allowed[file] {
			return changed
		}
		delete(allowed, file)
	}
	for i, file := range selected {
		if err := ctx.Err(); err != nil {
			return err
		}
		parent := path.Dir(file.Path)
		if ok, err := realFolder(ftp, path.Join(root, file.Kind)); err != nil || !ok {
			return changed
		}
		if file.Kind == "uploads" {
			if ok, err := realFolder(ftp, parent); err != nil || !ok {
				return changed
			}
		}
		info, err := ftp.Lstat(file.Path)
		if err != nil || !info.Mode().IsRegular() || temporaryEntry(file.Kind, file.Path, info) != file {
			return changed
		}
		if err := ftp.Remove(file.Path); err != nil {
			return fmt.Errorf("已清理 %d 项，删除失败：%w", i, err)
		}
		if file.Kind == "uploads" {
			_ = ftp.RemoveDirectory(parent) // only if still empty
		}
	}
	return nil
}
