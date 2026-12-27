package sshclient

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/pkg/sftp"
)

func (c *Client) FileSourceIdentity() (string, error) {
	conn, err := c.current()
	if err != nil {
		return "", err
	}
	if conn.local {
		return "", errors.New("请选择 SSH 服务器")
	}
	return conn.sourceIdentity(), nil
}

// The verified route survives a workspace ID change and does not depend on
// an alias, ephemeral source port or DNS address used for this login.
func (conn *connection) routeIdentity() string {
	hash := sha256.New()
	for _, peer := range conn.fileRoute {
		fmt.Fprintf(hash, "%q %q %q\n", peer.address, peer.user, peer.fingerprint)
	}
	return fmt.Sprintf("%x", hash.Sum(nil))
}

func (conn *connection) sourceIdentity() string {
	if len(conn.fileRoute) > 1 {
		return "proxy-v1:" + conn.routeIdentity()
	}
	// Preserve existing direct-connection manifests across upgrades.
	return conn.info.Host + "|" + conn.client.User() + "|" + conn.client.RemoteAddr().String()
}

// Each task owns its metadata channel and borrows extra channels only for bulk data.
// Closing or cancelling it has no effect on browsing or other downloads.
type RemoteDownload struct {
	ctx     context.Context
	conn    *connection
	ftp     *sftp.Client
	release func()
	file    RemoteFile
	info    os.FileInfo
}

func (d *RemoteDownload) Close() {
	d.release()
}

func (d *RemoteDownload) Metadata() RemoteFile { return d.file }
func (d *RemoteDownload) Server() string       { return d.conn.sourceIdentity() }

func (c *Client) OpenDownload(ctx context.Context, remote string) (*RemoteDownload, error) {
	return c.openDownload(ctx, remote, true)
}

func (c *Client) openDownload(ctx context.Context, remote string, transfer bool) (*RemoteDownload, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	conn, err := c.current()
	if err != nil {
		return nil, err
	}
	var channel *transferChannel
	if transfer {
		channel, err = conn.transferChannel(ctx, false)
	} else {
		channel, err = conn.primaryChannel(ctx)
	}
	if err != nil {
		return nil, err
	}
	ftp := channel.Client
	d := &RemoteDownload{ctx: ctx, conn: conn, ftp: ftp, release: sync.OnceFunc(channel.close)}
	if conn.info.Platform == "windows" {
		remote = strings.ReplaceAll(remote, `\`, "/")
	}
	started := time.Now()
	resolved, err := ftp.RealPath(remote)
	if err != nil {
		d.Close()
		return nil, err
	}
	conn.policy.observeRTT(time.Since(started))
	info, err := ftp.Stat(resolved)
	if err != nil {
		d.Close()
		return nil, err
	}
	if !info.IsDir() && !info.Mode().IsRegular() {
		d.Close()
		return nil, errors.New("请选择普通文件或文件夹")
	}
	d.info = info
	d.file = RemoteFile{Name: path.Base(resolved), Path: resolved, IsDir: info.IsDir(), Size: info.Size(), Modified: info.ModTime().Unix()}
	return d, nil
}

func (c *Client) FileMetadata(ctx context.Context, remote string) (RemoteFile, error) {
	d, err := c.openDownload(ctx, remote, false)
	if err != nil {
		return RemoteFile{}, err
	}
	defer d.Close()
	return d.Metadata(), nil
}

func (d *RemoteDownload) Transfer(dest io.Writer, offset int64, progress func(int64, int64, float64)) error {
	if d.file.IsDir {
		if offset != 0 {
			return errors.New("文件夹打包不能续传")
		}
		return d.archive(dest, progress)
	}
	return d.conn.downloadFileRange(d.ctx, d.ftp, d.file.Path, dest, offset, &d.file, progress)
}

func (c *Client) DownloadDirectory(ctx context.Context, remote string, dest io.Writer, progress func(int64, int64, float64)) error {
	d, err := c.OpenDownload(ctx, remote)
	if err != nil {
		return err
	}
	defer d.Close()
	if !d.file.IsDir {
		return errors.New("请选择文件夹打包")
	}
	return d.archive(dest, progress)
}

const smallArchiveFile = 64 << 10

type archiveItem struct {
	remote, name string
	info         os.FileInfo
}

// Re-check each path before opening, including small prefetched files.
// The streaming path writes directly to the ZIP. A nil writer requests a
// bounded in-memory read, never an unbounded ReadAll on a growing file.
func (d *RemoteDownload) archiveFile(item archiveItem, writer *downloadWriter) ([]byte, error) {
	if err := d.ctx.Err(); err != nil {
		return nil, err
	}
	matches := func(info os.FileInfo) bool {
		return info.Mode().IsRegular() && info.Size() == item.info.Size() && info.ModTime().Equal(item.info.ModTime())
	}
	changed := fmt.Errorf("打包期间文件发生变化：%s", item.name)
	current, err := d.ftp.Lstat(item.remote)
	if err != nil {
		return nil, err
	}
	if !matches(current) {
		return nil, changed
	}
	file, err := d.ftp.Open(item.remote)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var data []byte
	if writer == nil {
		data, err = readSized(file, item.info.Size(), smallArchiveFile)
		if err == nil && int64(len(data)) != item.info.Size() {
			return nil, changed
		}
	} else {
		err = d.conn.streamFile(d.ctx, file, 0, item.info.Size(), nil, writer)
	}
	if err != nil {
		return nil, err
	}
	after, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !matches(after) {
		return nil, changed
	}
	return data, nil
}

// Build ZIP locally over SFTP. Omit symlinks and special files.
func (d *RemoteDownload) archive(dest io.Writer, progress func(int64, int64, float64)) error {
	ctx, ftp, root, info := d.ctx, d.ftp, d.file.Path, d.info
	var items []archiveItem
	var total int64
	var walk func(string, string) error
	walk = func(dir, name string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		entries, err := ftp.ReadDirContext(ctx, dir)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if entry.Name() == "." || entry.Name() == ".." || strings.ContainsAny(entry.Name(), `/\`) {
				return errors.New("无效的远端文件名")
			}
			if entry.Mode()&os.ModeSymlink != 0 || (!entry.IsDir() && !entry.Mode().IsRegular()) {
				continue
			}
			file, archive := path.Join(dir, entry.Name()), path.Join(name, entry.Name())
			items = append(items, archiveItem{file, archive, entry})
			if entry.IsDir() {
				if err := walk(file, archive); err != nil {
					return err
				}
			} else {
				if entry.Size() < 0 || entry.Size() > (1<<63-1)-total {
					return errors.New("无效的文件大小")
				}
				total += entry.Size()
			}
		}
		return nil
	}
	name := path.Base(root)
	if name == "/" || name == "." {
		name = "files"
	}
	if name == ".." || strings.ContainsAny(name, `/\`) {
		return errors.New("无效的远端目录名")
	}
	items = append(items, archiveItem{root, name, info})
	if err := walk(root, name); err != nil {
		return err
	}
	archive := zip.NewWriter(dest)
	writer := &downloadWriter{total: total, started: time.Now(), progress: progress}
	writer.report(true)
	// Gather at most four small files at once. ZIP output and progress are
	// serialized in enumeration order. No worker survives an error or return.
	for start := 0; start < len(items); {
		if err := ctx.Err(); err != nil {
			return err
		}
		type result struct {
			data []byte
			err  error
		}
		var batch [4]result
		var group sync.WaitGroup
		end := start
		for end < len(items) && end-start < len(batch) {
			item := items[end]
			if !item.info.IsDir() && item.info.Size() > smallArchiveFile {
				if end == start {
					end++
				}
				break
			}
			slot := &batch[end-start]
			if !item.info.IsDir() {
				group.Go(func() { slot.data, slot.err = d.archiveFile(item, nil) })
			}
			end++
		}
		group.Wait()
		for i, item := range items[start:end] {
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := batch[i].err; err != nil {
				return err
			}
			header, err := zip.FileInfoHeader(item.info)
			if err != nil {
				return err
			}
			header.Name = item.name
			if item.info.IsDir() {
				header.Name += "/"
			} else {
				header.Method = zip.Deflate
			}
			output, err := archive.CreateHeader(header)
			if err != nil {
				return err
			}
			if item.info.IsDir() {
				continue
			}
			writer.dest = output
			if item.info.Size() > smallArchiveFile {
				if _, err := d.archiveFile(item, writer); err != nil {
					return err
				}
			} else if _, err := writer.Write(batch[i].data); err != nil {
				return err
			}
		}
		start = end
	}
	if err := archive.Close(); err != nil {
		return err
	}
	writer.report(true)
	return ctx.Err()
}

// Read one byte past the known size to distinguish a complete read from
// growth. Keep allocation and reads bounded even with malicious SFTP sizes.
func readSized(file io.Reader, size, limit int64) ([]byte, error) {
	if size < 0 || limit < 0 || limit > 20<<20 {
		return nil, errors.New("无效文件大小")
	}
	buf := make([]byte, min(size, limit)+1)
	n, err := io.ReadFull(file, buf)
	if err == io.EOF || err == io.ErrUnexpectedEOF {
		return buf[:n], nil
	}
	if err != nil {
		return nil, err
	}
	if int64(n) > limit {
		return buf, nil
	}
	// The file grew between Stat and Read. Do not return an editable
	// version of a prefix, even if a new writer is still appending.
	grown := make([]byte, limit+1)
	copy(grown, buf)
	m, err := io.ReadFull(file, grown[n:])
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		return nil, err
	}
	return grown[:n+m], nil
}

type FilePreview struct {
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	MIME      string `json:"mime"`
	Data      string `json:"data"`
	Truncated bool   `json:"truncated"`
	Version   string `json:"version,omitempty"`
}

func (c *Client) PreviewFile(ctx context.Context, remote string) (FilePreview, error) {
	result := FilePreview{Name: path.Base(strings.ReplaceAll(remote, `\`, "/"))}
	limit := int64(20 * 1024 * 1024)
	switch strings.ToLower(path.Ext(result.Name)) {
	case ".pdf":
		result.Kind, result.MIME = "pdf", "application/pdf"
	case ".png":
		result.Kind, result.MIME = "image", "image/png"
	case ".jpg", ".jpeg":
		result.Kind, result.MIME = "image", "image/jpeg"
	case ".gif":
		result.Kind, result.MIME = "image", "image/gif"
	case ".webp":
		result.Kind, result.MIME = "image", "image/webp"
	case ".bmp":
		result.Kind, result.MIME = "image", "image/bmp"
	default:
		result.Kind, result.MIME, limit = textKind(result.Name), "text/plain", textLimit
		if result.Kind == "" {
			return result, errors.New("暂不支持此文件格式预览")
		}
		if result.Kind == "markdown" {
			result.MIME = "text/markdown"
		}
	}
	ftp, windows, err := c.fileClient()
	if err != nil {
		return result, err
	}
	defer ftp.Close()
	stop := context.AfterFunc(ctx, func() { _ = ftp.Close() })
	defer stop()
	if err := ctx.Err(); err != nil {
		return result, err
	}
	if windows {
		remote = strings.ReplaceAll(remote, `\`, "/")
	}
	info, err := ftp.Stat(remote)
	if err != nil {
		return result, err
	}
	if !info.Mode().IsRegular() {
		return result, errors.New("请选择普通文件预览")
	}
	if result.Kind != "text" && result.Kind != "markdown" && info.Size() > limit {
		return result, errors.New("PDF 和图片预览最大支持 20 MiB，请下载后查看")
	}
	file, err := ftp.Open(remote)
	if err != nil {
		return result, err
	}
	defer file.Close()
	info, err = file.Stat()
	if err != nil {
		return result, err
	}
	if !info.Mode().IsRegular() {
		return result, errors.New("请选择普通文件预览")
	}
	data, err := readSized(file, info.Size(), limit)
	if ctx.Err() != nil {
		return result, ctx.Err()
	}
	if err != nil {
		return result, err
	}
	if len(data) > int(limit) {
		if result.Kind != "text" && result.Kind != "markdown" {
			return result, errors.New("文件超过预览大小限制")
		}
		data, result.Truncated = data[:limit], true
		// Only drop an incomplete trailing rune, not valid multibyte text.
		for i := len(data) - 1; i >= max(0, len(data)-utf8.UTFMax); i-- {
			if utf8.RuneStart(data[i]) {
				if !utf8.FullRune(data[i:]) {
					data = data[:i]
				}
				break
			}
		}
	}
	if result.Kind == "text" || result.Kind == "markdown" {
		if !result.Truncated && editableText(data) {
			if original, e := ftp.Lstat(remote); e == nil && original.Mode().IsRegular() {
				result.Version = textVersion(remote, info, data)
			}
		}
		result.Data = strings.ToValidUTF8(string(data), "�")
	} else {
		result.Data = base64.StdEncoding.EncodeToString(data)
	}
	return result, nil
}
