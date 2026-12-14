package sshclient

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestRemoteTextEditing(t *testing.T) {
	c, dir := testSFTPClient(t)
	ctx := context.Background()
	file := filepath.Join(dir, "脚本 ' demo.py")
	write := func(text string) {
		t.Helper()
		if err := os.WriteFile(file, []byte(text), 0750); err != nil {
			t.Fatal(err)
		}
		fixed := time.Unix(1700000000, 0)
		if err := os.Chtimes(file, fixed, fixed); err != nil {
			t.Fatal(err)
		}
	}
	write("old")
	preview, err := c.PreviewFile(ctx, file)
	if err != nil || preview.Version == "" || preview.Kind != "text" {
		t.Fatal(preview, err)
	}
	write("new")
	if _, err := c.SaveTextFile(ctx, file, preview.Version, "overwrite"); err == nil {
		t.Fatal("missed concurrent modification with identical size and mtime")
	}
	if data, _ := os.ReadFile(file); string(data) != "new" {
		t.Fatal("changed file overwritten")
	}
	preview, _ = c.PreviewFile(ctx, file)
	version, err := c.SaveTextFile(ctx, file, preview.Version, "一\r\n二\r\n")
	if err != nil || version == "" {
		t.Fatal(err)
	}
	saved, err := c.PreviewFile(ctx, file)
	if err != nil || saved.Version != version || saved.Data != "一\r\n二\r\n" {
		t.Fatal(saved, version, err)
	}
	if _, err := c.SaveTextFile(ctx, file, version, ""); err != nil {
		t.Fatal("second save", err)
	}
	info, _ := os.Stat(file)
	if info.Mode().Perm() != 0750 || info.Size() != 0 {
		t.Fatal("permissions or truncation", info)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Fatal("left staging files", entries)
	}
	link := filepath.Join(dir, "link.py")
	if err := os.Symlink(file, link); err != nil {
		t.Fatal(err)
	}
	if p, err := c.PreviewFile(ctx, link); err != nil || p.Version != "" {
		t.Fatal("editable link", p, err)
	}
	for _, data := range []string{"\xff", "binary\x00", strings.Repeat("x", textLimit+1)} {
		write(data)
		p, err := c.PreviewFile(ctx, file)
		if err != nil || p.Version != "" {
			t.Fatal("invalid text marked editable", err)
		}
		if _, err := c.SaveTextFile(ctx, file, version, data); err == nil {
			t.Fatal("accepted invalid text")
		}
	}
}

func TestTemporarySelectionAndCleanup(t *testing.T) {
	c, dir := testSFTPClient(t)
	ctx := context.Background()
	if items, err := c.ListTemporaryFiles(ctx); err != nil || len(items) != 0 {
		t.Fatal(items, err)
	}
	root := filepath.Join(dir, ".local", "share", "nohop-codex")
	images, uploads := filepath.Join(root, "images"), filepath.Join(root, "uploads")
	write := func(file string) string {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte("123"), 0600); err != nil {
			t.Fatal(err)
		}
		return file
	}
	image := write(filepath.Join(images, uuid.NewString()+".png"))
	dropped := write(filepath.Join(uploads, uuid.NewString(), "带 空格.txt"))
	busy := uuid.NewString()
	c.writingTemp.Store(busy, true)
	extra := filepath.Join(uploads, uuid.NewString())
	retain := []string{
		write(filepath.Join(images, "my-photo.jpg")), write(filepath.Join(images, busy+".png")),
		write(filepath.Join(images, uuid.NewString()+".txt")), write(filepath.Join(root, "hooks", "codex.py")),
		write(filepath.Join(uploads, "manual", "x")), write(filepath.Join(extra, "a")), write(filepath.Join(extra, "b")),
	}
	if err := os.Symlink(retain[0], filepath.Join(images, uuid.NewString()+".jpg")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Dir(retain[4]), filepath.Join(uploads, uuid.NewString())); err != nil {
		t.Fatal(err)
	}
	selection, err := c.ListTemporaryFiles(ctx)
	if err != nil || len(selection) != 2 || selection[0].Path != image || selection[1].Path != dropped {
		t.Fatal(selection, err)
	}
	forged := selection[1]
	forged.Path = retain[4]
	if err := c.CleanTemporaryFiles(ctx, []TemporaryFile{selection[0], forged}); err == nil {
		t.Fatal("accepted foreign file")
	}
	if err := os.WriteFile(dropped, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := c.CleanTemporaryFiles(ctx, selection); err == nil {
		t.Fatal("ignored stale selection")
	}
	selection, err = c.ListTemporaryFiles(ctx)
	if err != nil || len(selection) != 2 {
		t.Fatal(selection, err)
	}
	if err := c.CleanTemporaryFiles(ctx, selection); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{image, dropped, filepath.Dir(dropped)} {
		if _, err := os.Lstat(file); !os.IsNotExist(err) {
			t.Fatal("did not clean", file)
		}
	}
	for _, file := range retain {
		if _, err := os.Stat(file); err != nil {
			t.Fatal("deleted unrelated files", file)
		}
	}
	other := t.TempDir()
	outside := write(filepath.Join(other, uuid.NewString()+".png"))
	if err := os.Rename(images, images+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, images); err != nil {
		t.Fatal(err)
	}
	if items, err := c.ListTemporaryFiles(ctx); err != nil || len(items) != 0 {
		t.Fatal("followed symlinked images directory", items, err)
	}
	if err := c.CleanTemporaryFiles(ctx, selection); err == nil {
		t.Fatal("accepted stale items after directory change")
	}
	if _, err := os.Stat(outside); err != nil {
		t.Fatal(err)
	}
}
