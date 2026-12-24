package sshclient

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

func TestUploadRemoteDigest(t *testing.T) {
	if _, err := exec.LookPath("sha256sum"); err != nil {
		t.Skip("sha256sum unavailable")
	}
	id := uuid.NewString()
	folder := "project ' 训练"
	partName := ".nohop-upload-" + id + ".part"
	var requests atomic.Int32
	c, root := testSFTPWithExec(t, func(dir, command string) string {
		expected := uploadHashCommand(filepath.Join(dir, folder, partName), false)
		if command != expected {
			t.Errorf("unexpected digest command %q", command)
			return ""
		}
		if requests.Add(1) == 1 {
			return strings.Repeat("0", 64) + "  -\n"
		}
		out, err := exec.Command("sh", "-c", expected).Output()
		if err != nil {
			t.Error(err)
		}
		return string(out)
	})
	server, _ := c.FileSourceIdentity()
	dir := filepath.Join(root, folder)
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	payload := bytes.Repeat([]byte("hello"), 300000)
	local, part := filepath.Join(t.TempDir(), "demo.txt"), filepath.Join(dir, partName)
	if err := os.WriteFile(local, payload, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(part, payload[:1200000], 0600); err != nil {
		t.Fatal(err)
	}
	src, err := os.Open(local)
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	info, _ := src.Stat()
	resume := func() error {
		_, err := c.ResumeUpload(context.Background(), server, dir, id, info.Name(), src, info.Size(), info.ModTime().UnixNano(), nil)
		return err
	}
	if err := resume(); !errors.Is(err, errPrefixChanged) {
		t.Fatal("accepted mismatched SHA-256", err)
	}
	if err := resume(); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(filepath.Join(dir, info.Name())); err != nil || !bytes.Equal(got, payload) || requests.Load() != 2 {
		t.Fatal("bad remote digest or resumed bytes", err, requests.Load())
	}
}

func TestUploadQueueResume(t *testing.T) {
	c, dir := testSFTPClient(t)
	server, err := c.FileSourceIdentity()
	if err != nil {
		t.Fatal(err)
	}
	local := filepath.Join(t.TempDir(), "队列.bin")
	data := bytes.Repeat([]byte{45, 55, 67, 0, 99}, 450000)
	if err := os.WriteFile(local, data, 0600); err != nil {
		t.Fatal(err)
	}
	src, err := os.Open(local)
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	info, _ := src.Stat()
	id := uuid.NewString()
	part := filepath.Join(dir, ".nohop-upload-"+id+".part")
	remote := filepath.Join(dir, info.Name())
	run := func(ctx context.Context, progress func(int64, int64, float64)) error {
		t.Helper()
		_, err := c.ResumeUpload(ctx, server, dir, id, info.Name(), src, info.Size(), info.ModTime().UnixNano(), progress)
		return err
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	err = run(ctx, func(_, _ int64, _ float64) { cancel() })
	if !errors.Is(err, context.Canceled) {
		t.Fatal("cancel", err)
	}
	if _, err := os.Stat(remote); !os.IsNotExist(err) {
		t.Fatal("unfinished file visible at destination")
	}
	// Simulate disconnection after an unaligned partial write.
	const offset = 1234567
	if err := os.WriteFile(part, data[:offset], 0600); err != nil {
		t.Fatal(err)
	}
	if err := c.DiscardUpload(server+"other", dir, id); err == nil {
		t.Fatal("wrong host")
	}
	first := int64(-1)
	if err := run(context.Background(), func(done, _ int64, _ float64) {
		if first == -1 {
			first = done
		}
	}); err != nil {
		t.Fatal(err)
	}
	if content, err := os.ReadFile(remote); err != nil || first != offset || !bytes.Equal(content, data) {
		t.Fatal("upload bytes or resume offset", first, len(content), err)
	}
	if _, err := os.Stat(part); !os.IsNotExist(err) {
		t.Fatal("part left behind")
	}
	if err := run(context.Background(), nil); err == nil {
		t.Fatal("overwrote an existing path")
	}
	if err := os.Remove(remote); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(part, []byte("corrupt"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := run(context.Background(), nil); err == nil {
		t.Fatal("resumed a corrupt prefix")
	}
	if err := c.DiscardUpload(server, dir, id); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(local, part); err != nil {
		t.Fatal(err)
	}
	if err := run(context.Background(), nil); err == nil {
		t.Fatal("accepted symlink")
	}
	if err := c.DiscardUpload(server, dir, id); err == nil {
		t.Fatal("removed symlink")
	}
	if err := os.Remove(part); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(local, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := run(context.Background(), nil); err == nil {
		t.Fatal("resumed changed local file")
	}
	if _, err := os.Stat(remote); !os.IsNotExist(err) {
		t.Fatal("bad upload published")
	}
}

func TestResumeUploadWithOutOfOrderTail(t *testing.T) {
	c, root := testSFTPClient(t)
	server, _ := c.FileSourceIdentity()
	id := uuid.NewString()
	part := filepath.Join(root, ".nohop-upload-"+id+".part")
	data := bytes.Repeat([]byte("abcdef"), 50000)
	local := filepath.Join(t.TempDir(), "resume.bin")
	if err := os.WriteFile(local, data, 0600); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(local)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	info, _ := f.Stat()
	const confirmed = 65539
	resume := func() (string, error) {
		return c.ResumeUploadFrom(t.Context(), server, root, id, info.Name(), f, info.Size(), info.ModTime().UnixNano(), confirmed, nil)
	}
	// One acknowledged packet, a hole, and another packet further ahead.
	partial := bytes.Clone(data[:200000])
	clear(partial[confirmed : confirmed+packetBytes])
	partial[0] ^= 1
	if err := os.WriteFile(part, partial, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := resume(); !errors.Is(err, errPrefixChanged) {
		t.Fatal("accepted damaged confirmed bytes", err)
	}
	partial[0] = data[0]
	if err := os.WriteFile(part, partial, 0600); err != nil {
		t.Fatal(err)
	}
	path, err := resume()
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatal("did not repair unacknowledged bytes", err)
	}
}
