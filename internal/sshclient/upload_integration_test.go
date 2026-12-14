package sshclient

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

func testSFTPClient(t *testing.T) (*Client, string) {
	t.Helper()
	return testSFTPWithExec(t, nil)
}

func testSFTPWithExec(t *testing.T, output func(root, command string) string) (*Client, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("checks POSIX remote paths and permissions")
	}
	dir := t.TempDir()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	config := &ssh.ServerConfig{NoClientAuth: true}
	config.AddHostKey(signer(t))
	done := make(chan struct{})
	go func() {
		defer close(done)
		raw, err := listener.Accept()
		if err != nil {
			return
		}
		conn, channels, reqs, err := ssh.NewServerConn(raw, config)
		if err != nil {
			raw.Close()
			return
		}
		defer conn.Close()
		go ssh.DiscardRequests(reqs)
		for incoming := range channels {
			channel, requests, err := incoming.Accept()
			if err != nil {
				continue
			}
			go func() {
				defer channel.Close()
				for req := range requests {
					switch req.Type {
					case "exec":
						req.Reply(true, nil)
						result := dir
						if output != nil {
							var payload struct{ Command string }
							_ = ssh.Unmarshal(req.Payload, &payload)
							result = output(dir, payload.Command)
						}
						io.WriteString(channel, result)
						channel.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
						return
					case "subsystem":
						req.Reply(true, nil)
						server, err := sftp.NewServer(channel)
						if err != nil {
							return
						}
						defer server.Close()
						_ = server.Serve()
						return
					}
				}
			}()
		}
	}()
	sshConn, err := ssh.Dial("tcp", listener.Addr().String(), &ssh.ClientConfig{User: "test", HostKeyCallback: ssh.InsecureIgnoreHostKey()})
	if err != nil {
		t.Fatal(err)
	}
	c := New(func(TerminalEvent) {}, nil, nil, nil, nil)
	c.conn = &connection{client: sshConn, info: ConnectionInfo{Platform: "linux"}}
	t.Cleanup(func() { c.Disconnect(); <-done })
	return c, dir
}

func TestUploadImageOverSFTP(t *testing.T) {
	c, dir := testSFTPClient(t)
	png := []byte("\x89PNG\r\n\x1a\nexample")
	path, err := c.UploadImage(base64.StdEncoding.EncodeToString(png))
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(path) != dir || !strings.HasSuffix(path, ".png") {
		t.Fatal(path)
	}
	content, err := os.ReadFile(path)
	if err != nil || string(content) != string(png) {
		t.Fatal("upload contents", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatal(info.Mode())
	}
	files, _ := os.ReadDir(dir)
	if len(files) != 1 {
		t.Fatal("unexpected leftover upload files")
	}
}

func TestTerminalPhotoOverSFTP(t *testing.T) {
	c, remote := testSFTPClient(t)
	c.terminals["camera"] = &terminal{}
	defer delete(c.terminals, "camera")
	dir, id := t.TempDir(), uuid.NewString()
	var jpegData bytes.Buffer
	if err := jpeg.Encode(&jpegData, image.NewGray(image.Rect(0, 0, 64, 48)), nil); err != nil {
		t.Fatal(err)
	}
	local := filepath.Join(dir, id+".jpg")
	if err := os.WriteFile(local, jpegData.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for _, bad := range []string{"", "../" + id, id + ".jpg", "{" + id + "}", uuid.NewString()} {
		if _, err := c.UploadTerminalPhoto(ctx, "camera", dir, bad, nil); err == nil {
			t.Fatalf("accepted invalid or missing photo ID %q", bad)
		}
	}
	for _, tid := range []string{"", "closed"} {
		if _, err := c.UploadTerminalPhoto(ctx, tid, dir, id, nil); err == nil {
			t.Fatalf("accepted stale terminal %q", tid)
		}
	}
	badID := uuid.NewString()
	badPath := filepath.Join(dir, badID+".jpg")
	if err := os.WriteFile(badPath, []byte("not a jpeg"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := c.UploadTerminalPhoto(ctx, "camera", dir, badID, nil); err == nil {
		t.Fatal("accepted non-JPEG")
	}
	if err := os.Truncate(badPath, maxImageBytes+1); err != nil {
		t.Fatal(err)
	}
	if _, err := c.UploadTerminalPhoto(ctx, "camera", dir, badID, nil); err == nil {
		t.Fatal("accepted oversized photo")
	}
	cancelled, cancel := context.WithCancel(ctx)
	defer cancel()
	if _, err := c.UploadTerminalPhoto(cancelled, "camera", dir, id, func(int64, int64, float64) { cancel() }); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel ignored: %v", err)
	}
	if _, err := c.UploadTerminalPhoto(ctx, "camera", dir, id, func(sent, _ int64, _ float64) {
		if sent == 0 {
			c.mu.Lock()
			c.terminals["camera"] = &terminal{}
			c.mu.Unlock()
		}
	}); err == nil {
		t.Fatal("accepted a replacement terminal")
	}
	if files, err := os.ReadDir(remote); err != nil || len(files) != 0 {
		t.Fatalf("unexpected partial uploads: %v %v", files, err)
	}
	var sent, total int64
	path, err := c.UploadTerminalPhoto(ctx, "camera", dir, id, func(n, size int64, _ float64) { sent, total = n, size })
	if err != nil || filepath.Dir(path) != remote || filepath.Ext(path) != ".jpg" || !temporaryID(strings.TrimSuffix(filepath.Base(path), ".jpg")) {
		t.Fatalf("invalid destination: %q %v", path, err)
	}
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, jpegData.Bytes()) || sent != int64(len(got)) || total != sent {
		t.Fatalf("photo or progress mismatch: %d/%d %v", sent, total, err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("expected private photo: %v %v", info, err)
	}
}

func TestDropFileOverSFTP(t *testing.T) {
	c, dir := testSFTPClient(t)
	c.terminals["drop"] = &terminal{}
	defer delete(c.terminals, "drop")
	file := filepath.Join(t.TempDir(), "my '文档'.txt")
	if err := os.WriteFile(file, []byte("upload contents"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := c.DropFile(context.Background(), "missing", file, nil); err == nil {
		t.Fatal("closed tab accepted")
	}
	if _, err := c.DropFile(context.Background(), "drop", dir, nil); err == nil {
		t.Fatal("directory accepted")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := c.DropFile(ctx, "drop", file, nil); err == nil {
		t.Fatal("cancel ignored")
	}
	var size int64
	name, err := c.DropFile(context.Background(), "drop", file, func(n, total int64, speed float64) { size = n })
	if err != nil {
		t.Fatal(err)
	}
	content, err := os.ReadFile(name)
	if err != nil || string(content) != "upload contents" || int64(len(content)) != size || filepath.Dir(name) != dir {
		t.Fatal(name, err, size)
	}
}

func TestAttachPickedFile(t *testing.T) {
	c, remote := testSFTPClient(t)
	c.terminals["attach"] = &terminal{}
	defer delete(c.terminals, "attach")
	dir := t.TempDir()
	file := filepath.Join(dir, "my '文档'.txt")
	if err := os.WriteFile(file, []byte("before"), 0600); err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(file)
	if err != nil {
		t.Fatal(err)
	}
	if !c.HasTerminal("attach") || c.HasTerminal("stale") {
		t.Fatal("invalid terminal state")
	}
	if err = os.Rename(file, filepath.Join(dir, "old")); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(file, []byte("unsafe"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.Chtimes(file, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if _, err = c.AttachFile(context.Background(), "attach", file, info, nil); err == nil {
		t.Fatal("accepted file replaced after preview")
	}
	info, err = os.Lstat(file)
	if err != nil {
		t.Fatal(err)
	}
	data := bytes.Repeat([]byte("file contents"), 64000)
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = c.AttachFile(context.Background(), "attach", file, info, nil); err == nil {
		t.Fatal("accepted changed file")
	}
	info, err = os.Lstat(file)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if _, err = c.AttachFile(ctx, "attach", file, info, func(_, _ int64, _ float64) { cancel() }); !errors.Is(err, context.Canceled) {
		t.Fatal("cancellation failed", err)
	}
	if list, err := os.ReadDir(remote); err != nil || len(list) != 0 {
		t.Fatal("unexpected partial upload", list, err)
	}
	path, err := c.AttachFile(context.Background(), "attach", file, info, nil)
	if err != nil || filepath.Base(path) != filepath.Base(file) {
		t.Fatal("file name changed", path, err)
	}
	if uploaded, err := os.ReadFile(path); err != nil || !bytes.Equal(uploaded, data) {
		t.Fatal("file contents mismatch", err)
	}
	if uploaded, err := os.Stat(path); err != nil || uploaded.Mode().Perm() != 0600 {
		t.Fatalf("expected private attachment, got %v %v", uploaded, err)
	}
}

func TestLocalAttachmentInsertsOriginalPath(t *testing.T) {
	c := New(func(TerminalEvent) {}, nil, nil, nil, nil)
	c.conn = &connection{local: true}
	c.terminals["local"] = &terminal{}
	original := filepath.Join(t.TempDir(), "log.txt")
	if err := os.WriteFile(original, nil, 0600); err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(original)
	if err != nil {
		t.Fatal(err)
	}
	if path, err := c.AttachFile(context.Background(), "local", original, info, nil); err != nil || path != original {
		t.Fatalf("local attachment: %q %v", path, err)
	}
}
