package sshclient

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestTransferPolicyAdaptsPerConnectionAndDirection(t *testing.T) {
	c := &Client{conn: &connection{}}
	p := &c.conn.policy
	p.observeRTT(80 * time.Millisecond)
	p.observePackets(downstream, 22*time.Millisecond, true)
	p.observePackets(upstream, 5*time.Millisecond, true)
	idle := p.window(downstream)
	p.input()
	slow, fast := p.window(downstream), p.window(upstream)
	if slow >= idle || slow < 4 || slow > 6 || fast != 16 {
		t.Fatalf("idle=%d slow=%d fast=%d", idle, slow, fast)
	}
	p.observeRTT(800 * time.Millisecond)
	if p.window(downstream) != slow {
		t.Fatal("queued RTT inflated the bandwidth estimate")
	}
	if err := c.SetTransferMode("invalid"); err == nil {
		t.Fatal("accepted invalid mode")
	}
	if err := c.SetTransferMode("throughput"); err != nil || p.window(downstream) != readWindow {
		t.Fatal(err)
	}
	if err := c.SetTransferMode("interactive"); err != nil || p.window(downstream) != slow {
		t.Fatal(err)
	}
	p.observePackets(downstream, 5*time.Millisecond, true)
	if p.window(downstream) < 16 {
		t.Fatal("fast download was unnecessarily throttled")
	}
	if other := (&connection{}).policy.window(downstream); other != 16 {
		t.Fatal("leaked budget across connections")
	}
}

func TestReadSizedHandlesStaleMetadata(t *testing.T) {
	payload := []byte("abcdef")
	for _, size := range []int64{0, 1, 6, 50, 1 << 62} {
		for _, limit := range []int64{0, 5, 6, 1024} {
			value, err := readSized(bytes.NewReader(payload), size, limit)
			if err != nil || !bytes.Equal(value, payload[:min(int64(len(payload)), limit+1)]) {
				t.Fatalf("size=%d limit=%d got=%q err=%v", size, limit, value, err)
			}
		}
	}
	if _, err := readSized(brokenUpload{}, 123, 1024); err == nil {
		t.Fatal("ignored a read error")
	}
	if _, err := readSized(bytes.NewReader(nil), -1, textLimit); err == nil {
		t.Fatal("accepted negative size")
	}
}

func TestBrowseCancellationAndLinks(t *testing.T) {
	c, root := testSFTPClient(t)
	folder := filepath.Join(root, "dir")
	if err := os.Mkdir(folder, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("dir", filepath.Join(root, "good")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("missing", filepath.Join(root, "broken")); err != nil {
		t.Fatal(err)
	}
	if _, err := c.ResolveHome(t.Context()); err != nil {
		t.Fatal(err)
	}
	conn, _ := c.current()
	ftp := conn.sftp
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := c.ListFilesContext(ctx, root); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	result, err := c.ListFilesContext(context.Background(), root)
	if err != nil || len(result.Entries) != 3 || result.Entries[1].Name != "good" || !result.Entries[1].IsDir || result.Entries[2].Name != "broken" || result.Entries[2].IsDir {
		t.Fatal(result, err)
	}
	if conn.sftp != ftp {
		t.Fatal("shared directory connection replaced after cancellation")
	}
}

func TestTerminalScreenshotCancellationAndIdentity(t *testing.T) {
	c, root := testSFTPClient(t)
	c.terminals["t"] = &terminal{}
	defer delete(c.terminals, "t")
	image := base64.StdEncoding.EncodeToString(append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 2<<20)...))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if _, err := c.UploadTerminalImage(ctx, "missing", image, nil); err == nil {
		t.Fatal("uploaded to closed tab")
	}
	if _, err := c.UploadTerminalImage(ctx, "t", image, func(n, total int64, _ float64) { cancel() }); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel ignored: %v", err)
	}
	if _, err := c.UploadTerminalImage(context.Background(), "t", image, func(n, total int64, _ float64) {
		if n == 0 {
			c.mu.Lock()
			c.terminals["t"] = &terminal{}
			c.mu.Unlock()
		}
	}); err == nil {
		t.Fatal("accepted a replacement terminal")
	}
	left, err := os.ReadDir(root)
	if err != nil || len(left) != 0 {
		t.Fatalf("partial screenshot remained: %v %v", left, err)
	}
}

func TestDownloadTaskMixedArchive(t *testing.T) {
	c, root := testSFTPClient(t)
	if err := os.Mkdir(filepath.Join(root, "empty"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("missing", filepath.Join(root, "broken")); err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{"a": {}, "b": {0, 2}, "c": bytes.Repeat([]byte{9}, smallArchiveFile), "d": bytes.Repeat([]byte{8}, smallArchiveFile+1), "e": {1}}
	for name, data := range files {
		if err := os.WriteFile(filepath.Join(root, name), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	task, err := c.OpenDownload(context.Background(), root)
	if err != nil {
		t.Fatal(err)
	}
	defer task.Close()
	if task.Server() == "" || !task.Metadata().IsDir {
		t.Fatal("missing download identity")
	}
	var dest bytes.Buffer
	if err = task.Transfer(&dest, 1, nil); err == nil {
		t.Fatal("accepted ZIP resume")
	}
	if err = task.Transfer(&dest, 0, nil); err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(dest.Bytes()), int64(dest.Len()))
	if err != nil || len(z.File) != len(files)+2 {
		t.Fatal("invalid zip", err)
	}
	for _, entry := range z.File {
		if entry.FileInfo().IsDir() {
			continue
		}
		r, err := entry.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(r)
		r.Close()
		name := filepath.Base(entry.Name)
		expected, ok := files[name]
		if err != nil || !ok || !bytes.Equal(data, expected) {
			t.Fatal(name, err)
		}
		delete(files, name)
	}
	if len(files) > 0 {
		t.Fatal("missing entries")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := c.DownloadDirectory(ctx, root, io.Discard, func(int64, int64, float64) { cancel() }); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel: %v", err)
	}
	if err := c.DownloadDirectory(context.Background(), root, io.Discard, func(int64, int64, float64) { _ = os.Remove(filepath.Join(root, "a")) }); err == nil {
		t.Fatal("missing file was silently ignored")
	}
}
