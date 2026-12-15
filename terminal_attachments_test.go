package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestTerminalAttachmentTokens(t *testing.T) {
	a := newApp()
	dir := t.TempDir()
	files := []string{filepath.Join(dir, "训练 log 1.txt"), filepath.Join(dir, "a'b.png")}
	for _, name := range files {
		if err := os.WriteFile(name, []byte("abc"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	batch, err := a.registerAttachments("host:one", files)
	if err != nil || len(batch) != len(files) || batch[0].ID == batch[1].ID {
		t.Fatalf("unexpected preview %#v %v", batch, err)
	}
	// Verify the wire fields, not substrings. TempDir's basename ("001")
	// can also appear in a perfectly valid opaque attachment ID.
	payload, err := json.Marshal(batch)
	if err != nil {
		t.Fatal(err)
	}
	var previews []map[string]any
	if err := json.Unmarshal(payload, &previews); err != nil {
		t.Fatal(err)
	}
	if len(previews) != len(files) {
		t.Fatalf("got %d previews, want %d", len(previews), len(files))
	}
	for i, preview := range previews {
		id := batch[i].ID
		if uuid.Validate(id) != nil || len(preview) != 3 || preview["id"] != id ||
			preview["name"] != filepath.Base(files[i]) || preview["size"] != float64(3) {
			t.Fatalf("preview %d must contain only a UUID, base name and file size", i)
		}
	}
	for _, tt := range []struct{ term, token string }{
		{"host:two", batch[0].ID}, {"other:one", batch[0].ID}, {"host:one", files[0]},
	} {
		if _, err := a.UploadTerminalFile(tt.term, tt.token, "upload"); err == nil || !strings.Contains(err.Error(), "失效") {
			t.Errorf("unexpected token routing for %+v: %v", tt, err)
		}
	}
	other, err := a.registerAttachments("host:two", files[:1])
	if err != nil {
		t.Fatal(err)
	}
	a.clearAttachments("host:one")
	for _, file := range batch {
		if _, ok := a.attachments.Load(file.ID); ok {
			t.Fatal("closed tab left a token behind")
		}
	}
	if _, ok := a.attachments.Load(other[0].ID); !ok {
		t.Fatal("affected another tab")
	}
	a.ReleaseTerminalFiles([]string{other[0].ID, other[0].ID, "missing"})
	if _, ok := a.attachments.Load(other[0].ID); ok {
		t.Fatal("released token still active")
	}
	for _, file := range files {
		if data, err := os.ReadFile(file); err != nil || string(data) != "abc" {
			t.Fatal("picker cleanup affected original", file)
		}
	}
}

func TestTerminalAttachmentInvalidBatch(t *testing.T) {
	a := newApp()
	dir := t.TempDir()
	path := filepath.Join(dir, "valid")
	if err := os.WriteFile(path, []byte("text"), 0600); err != nil {
		t.Fatal(err)
	}
	invalid := []string{dir, "app.go", path + "-gone"}
	if link := path + "-link"; os.Symlink(path, link) == nil {
		invalid = append(invalid, link)
	}
	if bad := path + "\n"; os.WriteFile(bad, nil, 0600) == nil {
		invalid = append(invalid, bad)
	}
	for _, file := range invalid {
		if _, err := a.registerAttachments("a:t", []string{path, file}); err == nil {
			t.Errorf("accepted invalid selection %q", file)
		}
	}
	a.attachments.Range(func(_, _ any) bool { t.Fatal("partial selection retained"); return false })
	if selection, err := a.registerAttachments("a:t", nil); err != nil || selection == nil || len(selection) != 0 {
		t.Fatal("cancelled picker should return an empty array", selection, err)
	}
}
