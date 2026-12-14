package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"testing"

	"nohop-codex/internal/sshclient"
)

func TestNativeUploadChoices(t *testing.T) {
	root := t.TempDir()
	sources := []string{filepath.Join(t.TempDir(), "1.txt"), filepath.Join(t.TempDir(), "2.txt")}
	for _, file := range sources {
		if err := os.WriteFile(file, []byte("hello"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := uploadPath(root, "../invalid"); err == nil {
		t.Fatal("untrusted upload ID accepted")
	}
	if _, err := queueUploads(root, "server", "/work", append(sources, root)); err == nil {
		t.Fatal("directory accepted")
	}
	if items, _ := os.ReadDir(root); len(items) != 0 {
		t.Fatal("partial batch records leaked")
	}
	choices, err := queueUploads(root, "server", "/work", sources)
	if err != nil || len(choices) != 2 || choices[0].ID == choices[1].ID || choices[0].Name != "1.txt" || choices[1].Size != 5 {
		t.Fatal(choices, err)
	}
	for _, pick := range choices {
		file, err := uploadPath(root, pick.ID)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = os.Stat(file); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRemoveAndroidPickerCopy(t *testing.T) {
	app := t.TempDir()
	root := filepath.Join(app, "files", "sftp-downloads")
	cache := filepath.Join(app, "cache", "wails-picker")
	write := func(dir string) string {
		t.Helper()
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		file := filepath.Join(dir, "report.txt")
		if err := os.WriteFile(file, []byte("report"), 0600); err != nil {
			t.Fatal(err)
		}
		return file
	}
	original := write(filepath.Join(app, "documents"))
	foreign := write(filepath.Join(cache, "other"))
	picked := write(filepath.Join(cache, "1234567"))
	if err := os.Symlink(filepath.Dir(original), filepath.Join(cache, "55555")); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{picked, original, foreign, filepath.Join(cache, "55555", "report.txt")} {
		removePickerCopy(root, file)
	}
	if _, err := os.Stat(filepath.Dir(picked)); !os.IsNotExist(err) {
		t.Fatal("picker copy not removed")
	}
	for _, file := range []string{original, foreign} {
		if _, err := os.Stat(file); err != nil {
			t.Fatal("unrelated file removed", err)
		}
	}
}

func TestOfflineExportFromCompletedDownload(t *testing.T) {
	root := t.TempDir()
	source := downloadSource{ConnectionID: "server", File: sshclient.RemoteFile{Name: "file", Size: 3}}
	if _, err := completedDownload(root, "x"); err == nil {
		t.Fatal("offered to save a missing transfer")
	}
	staged, err := prepareDownload(context.Background(), root, "x", source, func(w io.Writer, offset int64) error {
		_, err := io.WriteString(w, "abc")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if path, err := completedDownload(root, "x"); err != nil || path != staged {
		t.Fatal(path, err)
	}
	if err := os.Truncate(staged, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := completedDownload(root, "x"); err == nil {
		t.Fatal("offered incomplete download")
	}
}
