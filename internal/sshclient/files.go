package sshclient

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
)

type RemoteFile struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	IsDir    bool   `json:"isDir"`
	Size     int64  `json:"size"`
	Modified int64  `json:"modified"`
}
type RemoteDirectory struct {
	Path    string       `json:"path"`
	Parent  string       `json:"parent"`
	Entries []RemoteFile `json:"entries"`
}

// Use an independent SFTP channel so transfers don't block terminal controls or disconnect.
func (c *Client) fileClient() (*sftp.Client, bool, error) {
	conn, err := c.current()
	if err != nil {
		return nil, false, err
	}
	return conn.fileClient()
}

func (conn *connection) fileClient() (*sftp.Client, bool, error) {
	if conn.local {
		return nil, false, errors.New("SFTP 文件浏览需要选择 SSH 服务器")
	}
	ftp, err := openChannel(context.Background(), conn, func() (*sftp.Client, error) {
		return sftp.NewClient(conn.client, sftp.UseConcurrentWrites(true), sftp.MaxConcurrentRequestsPerFile(conn.policy.window(downstream)))
	})
	return ftp, conn.info.Platform == "windows", err
}

func (conn *connection) detachSFTP(expired *time.Timer) *sftp.Client {
	conn.sftpMu.Lock()
	defer conn.sftpMu.Unlock()
	if expired != nil && conn.sftpIdle != expired {
		return nil
	}
	if conn.sftpIdle != nil {
		conn.sftpIdle.Stop()
		conn.sftpIdle = nil
	}
	ftp := conn.sftp
	conn.sftp = nil
	return ftp
}

func (conn *connection) closeSFTP() {
	if ftp := conn.detachSFTP(nil); ftp != nil {
		_ = ftp.Close()
	}
}

// Transfers have their own clients. Only reclaim the shared directory
// channel when no path completion or directory listing is using it.
func (conn *connection) releaseIdleSFTP() bool {
	return conn.expireSFTP(nil)
}

func (conn *connection) expireSFTP(expired *time.Timer) bool {
	if !conn.browseMu.TryLock() {
		return false
	}
	ftp := conn.detachSFTP(expired)
	conn.browseMu.Unlock()
	if ftp == nil {
		return false
	}
	// Close can wait for the peer's EOF.
	go ftp.Close()
	return true
}

func (conn *connection) finishBrowse() {
	conn.sftpMu.Lock()
	if conn.sftp != nil {
		if conn.sftpIdle != nil {
			conn.sftpIdle.Stop()
		}
		var timer *time.Timer
		timer = time.AfterFunc(15*time.Second, func() {
			conn.sftpMu.Lock()
			expired := timer
			conn.sftpMu.Unlock()
			conn.expireSFTP(expired)
		})
		conn.sftpIdle = timer
	}
	conn.sftpMu.Unlock()
	conn.browseMu.RUnlock()
}

func (conn *connection) cachedFileClient(ctx context.Context) (*sftp.Client, error) {
	if conn.local {
		return nil, errors.New("SFTP 文件浏览需要选择 SSH 服务器")
	}
	conn.sftpMu.Lock()
	defer conn.sftpMu.Unlock()
	if conn.sftp == nil {
		ftp, err := openChannel(ctx, conn, func() (*sftp.Client, error) { return sftp.NewClient(conn.client) })
		if err != nil {
			return nil, err
		}
		conn.sftp = ftp
	}
	return conn.sftp, nil
}

func (conn *connection) resetCachedFileClient(failed *sftp.Client) {
	conn.sftpMu.Lock()
	if conn.sftp == failed {
		conn.sftp = nil
	} else {
		failed = nil
	}
	conn.sftpMu.Unlock()
	if failed != nil {
		_ = failed.Close()
	}
}

func (c *Client) ListFiles(dir string) (RemoteDirectory, error) {
	return c.ListFilesContext(context.Background(), dir)
}

// Resolve only the path when a caller doesn't need directory entries.
func (conn *connection) resolveDirectory(ctx context.Context, dir string) (*sftp.Client, string, error) {
	if dir == "" {
		dir = "."
	}
	if conn.info.Platform == "windows" {
		dir = strings.ReplaceAll(dir, `\`, "/")
	}
	for attempt := 0; ; attempt++ {
		if err := ctx.Err(); err != nil {
			return nil, "", err
		}
		ftp, err := conn.cachedFileClient(ctx)
		if err != nil {
			return nil, "", err
		}
		if err := ctx.Err(); err != nil {
			return nil, "", err
		}
		resolved, err := ftp.RealPath(dir)
		if ctx.Err() != nil {
			return nil, "", ctx.Err()
		}
		if err == nil {
			return ftp, resolved, nil
		}
		var statusErr *sftp.StatusError
		if attempt > 0 || errors.As(err, &statusErr) {
			return nil, "", fmt.Errorf("无法定位目录：%w", err)
		}
		conn.resetCachedFileClient(ftp)
	}
}

func (c *Client) ResolveHome(ctx context.Context) (string, error) {
	conn, err := c.current()
	if err != nil {
		return "", err
	}
	conn.browseMu.RLock()
	defer conn.finishBrowse()
	_, dir, err := conn.resolveDirectory(ctx, ".")
	return dir, err
}

func (c *Client) ListFilesContext(ctx context.Context, dir string) (RemoteDirectory, error) {
	result := RemoteDirectory{Entries: []RemoteFile{}}
	conn, err := c.current()
	if err != nil {
		return result, err
	}
	conn.browseMu.RLock()
	defer conn.finishBrowse()
	ftp, resolved, err := conn.resolveDirectory(ctx, dir)
	if err != nil {
		return result, err
	}
	entries, err := ftp.ReadDirContext(ctx, resolved)
	if ctx.Err() != nil {
		return result, ctx.Err()
	}
	if err != nil {
		return result, fmt.Errorf("无法读取目录：%w", err)
	}
	result.Path, result.Parent = resolved, path.Dir(resolved)
	result.Entries = make([]RemoteFile, len(entries))
	var links []int
	for i, entry := range entries {
		result.Entries[i] = RemoteFile{entry.Name(), path.Join(resolved, entry.Name()), entry.IsDir(), entry.Size(), entry.ModTime().Unix()}
		if entry.Mode()&os.ModeSymlink != 0 {
			links = append(links, i)
		}
	}
	// Each worker owns disjoint entries. Broken links remain visible. A
	// cancelled listing never closes the channel shared by path completion.
	var workers sync.WaitGroup
	for worker := 0; worker < min(len(links), 8); worker++ {
		workers.Go(func() {
			for i := worker; i < len(links) && ctx.Err() == nil; i += 8 {
				entry := &result.Entries[links[i]]
				if info, e := ftp.Stat(entry.Path); e == nil {
					entry.IsDir = info.IsDir()
				}
			}
		})
	}
	workers.Wait()
	if err := ctx.Err(); err != nil {
		return RemoteDirectory{}, err
	}
	sort.Slice(result.Entries, func(i, j int) bool {
		a, b := result.Entries[i], result.Entries[j]
		if a.IsDir != b.IsDir {
			return a.IsDir
		}
		return a.Name < b.Name
	})
	return result, nil
}

func (c *Client) DownloadFile(remote string, dest io.Writer) error {
	return c.DownloadFileWithProgress(remote, dest, nil)
}

func (c *Client) DownloadFileWithProgress(remote string, dest io.Writer, progress func(int64, int64, float64)) error {
	return c.DownloadFileRange(context.Background(), remote, dest, 0, nil, progress)
}

// A resume is accepted only for the same remote file version.
func (c *Client) DownloadFileRange(ctx context.Context, remote string, dest io.Writer, offset int64, expected *RemoteFile, progress func(int64, int64, float64)) error {
	conn, err := c.current()
	if err != nil {
		return err
	}
	ftp, windows, err := conn.fileClient()
	if err != nil {
		return err
	}
	defer ftp.Close()
	stop := context.AfterFunc(ctx, func() { _ = ftp.Close() })
	defer stop()
	if windows {
		remote = strings.ReplaceAll(remote, `\`, "/")
	}
	return conn.downloadFileRange(ctx, ftp, remote, dest, offset, expected, progress)
}

func (conn *connection) downloadFileRange(ctx context.Context, ftp *sftp.Client, remote string, dest io.Writer, offset int64, expected *RemoteFile, progress func(int64, int64, float64)) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	// Reject special files before opening: opening a FIFO can block indefinitely.
	started := time.Now()
	info, err := ftp.Stat(remote)
	if err != nil {
		return fmt.Errorf("无法读取远端文件：%w", err)
	}
	conn.policy.observeRTT(time.Since(started))
	if !info.Mode().IsRegular() {
		return fmt.Errorf("请选择普通文件下载")
	}
	file, err := ftp.Open(remote)
	if err != nil {
		return fmt.Errorf("无法打开远端文件：%w", err)
	}
	defer file.Close()
	info, err = file.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("请选择普通文件下载")
	}
	if offset < 0 || offset > info.Size() {
		return errors.New("无效续传位置")
	}
	if expected != nil && (expected.Size != info.Size() || expected.Modified != info.ModTime().Unix()) {
		return errors.New("远端文件已变化，请移除下载记录后重新下载")
	}
	writer := &downloadWriter{dest: dest, total: info.Size(), transferred: offset, initial: offset, started: time.Now(), progress: progress}
	writer.report(true)
	if err := conn.streamBulk(ctx, file, remote, info, offset, info.Size(), nil, writer); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("下载失败：%w", err)
	}
	after, err := file.Stat()
	if err != nil {
		return err
	}
	if after.Size() != info.Size() || after.ModTime() != info.ModTime() {
		return errors.New("下载期间远端文件已变化，请重新下载")
	}
	writer.report(true)
	return nil
}

// Throttle events to keep large transfers from flooding the WebView bridge.
type downloadWriter struct {
	dest                        io.Writer
	total, transferred, initial int64
	started, last               time.Time
	progress                    func(int64, int64, float64)
}

func (w *downloadWriter) Write(p []byte) (int, error) {
	n, err := w.dest.Write(p)
	w.transferred += int64(n)
	w.report(false)
	return n, err
}
func (w *downloadWriter) report(force bool) {
	if w.progress == nil {
		return
	}
	now := time.Now()
	if !force && now.Sub(w.last) < 200*time.Millisecond {
		return
	}
	w.last = now
	elapsed := now.Sub(w.started).Seconds()
	speed := float64(0)
	if elapsed > 0 {
		speed = float64(w.transferred-w.initial) / elapsed
	}
	w.progress(w.transferred, w.total, speed)
}
