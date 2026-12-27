package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
)

type UploadChoice struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Size int64  `json:"size"`
}

// The renderer only receives an opaque ID. Bind the native picker result to
// the chosen server and destination so no UI API accepts a local source path.
type uploadRecord struct {
	Local, Server, Directory string
	Size, Modified           int64
}

func uploadPath(root, id string) (string, error) {
	token, err := uuid.Parse(id)
	if err != nil || token.String() != id || token.Version() != 4 {
		return "", errors.New("上传请求 ID 无效")
	}
	return filepath.Join(root, "upload-"+id+".json"), nil
}

func queueUploads(root, server, dir string, paths []string) (choices []UploadChoice, err error) {
	choices = []UploadChoice{}
	if len(paths) == 0 {
		return choices, nil
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	var created []string
	defer func() {
		if err != nil {
			for _, file := range created {
				_ = os.Remove(file)
			}
		}
	}()
	for _, local := range paths {
		info, err := os.Lstat(local)
		if err != nil {
			return nil, err
		}
		if !filepath.IsAbs(local) || !info.Mode().IsRegular() || strings.ContainsAny(info.Name(), "/\\\x00\r\n") {
			return nil, errors.New("只能选择普通文件，不能包含符号链接或无效文件名")
		}
		item := UploadChoice{ID: uuid.NewString(), Name: info.Name(), Size: info.Size()}
		record := uploadRecord{Local: local, Server: server, Directory: dir, Size: info.Size(), Modified: info.ModTime().UnixNano()}
		file, _ := uploadPath(root, item.ID)
		out, err := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return nil, err
		}
		created = append(created, file)
		err = json.NewEncoder(out).Encode(record)
		if err := errors.Join(err, out.Close()); err != nil {
			return nil, err
		}
		choices = append(choices, item)
	}
	return choices, nil
}

func (a *App) SelectUploads(id, dir string) ([]UploadChoice, error) {
	c, err := a.boundClient(id)
	if err != nil {
		return nil, err
	}
	root, err := a.downloadRoot()
	if err != nil {
		return nil, err
	}
	server, err := c.FileSourceIdentity()
	if err != nil {
		return nil, err
	}
	dest, err := c.FileMetadata(a.ctx, dir)
	if err != nil {
		return nil, err
	}
	if !dest.IsDir {
		return nil, errors.New("请先选择上传目录")
	}
	paths, err := application.Get().Dialog.OpenFile().SetTitle("选择要上传的文件").PromptForMultipleSelection()
	if err != nil {
		return nil, err
	}
	choices, err := queueUploads(root, server, dest.Path, paths)
	if err != nil && runtime.GOOS == "android" {
		for _, file := range paths {
			removePickerCopy(root, file)
		}
	}
	return choices, err
}

// Android's system picker makes a private cache copy for each selection. Keep
// it for paused jobs only. A desktop selection always refers to the original.
func removePickerCopy(root, file string) {
	if !filepath.IsAbs(file) || filepath.Clean(file) != file {
		return
	}
	cache := filepath.Join(filepath.Dir(filepath.Dir(root)), "cache", "wails-picker")
	dir := filepath.Dir(file)
	if filepath.Dir(dir) != cache {
		return
	}
	if _, err := strconv.ParseInt(filepath.Base(dir), 10, 64); err != nil {
		return
	}
	if real, err := filepath.EvalSymlinks(file); err != nil || real != file {
		return
	}
	if info, err := os.Lstat(file); err == nil && info.Mode().IsRegular() {
		if os.Remove(file) == nil {
			_ = os.Remove(dir) // Only if empty.
		}
	}
}

func removeUploadRecord(record uploadRecord, manifest string) error {
	if err := os.Remove(manifest); err != nil {
		return err
	}
	_ = os.Remove(manifest + ".offset")
	if runtime.GOOS == "android" {
		removePickerCopy(filepath.Dir(manifest), record.Local)
	}
	return nil
}

func (a *App) loadUpload(id string) (uploadRecord, string, error) {
	var record uploadRecord
	root, err := a.downloadRoot()
	if err != nil {
		return record, "", err
	}
	file, err := uploadPath(root, id)
	if err != nil {
		return record, "", err
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return record, file, err
	}
	if err := json.Unmarshal(data, &record); err != nil {
		return record, file, err
	}
	return record, file, nil
}

func (a *App) ResumeUpload(id, requestID string) (string, error) {
	ctx, finish, err := a.beginFileOperation(requestID)
	if err != nil {
		return "", err
	}
	defer finish()
	record, file, err := a.loadUpload(requestID)
	if err != nil {
		return "", errors.New("未找到有效的上传记录，请重新选择文件")
	}
	c, err := a.boundClient(id)
	if err != nil {
		return "", err
	}
	info, err := os.Lstat(record.Local)
	if err != nil || !info.Mode().IsRegular() {
		return "", errors.New("本地文件已不可用，请重新选择文件")
	}
	source, err := os.Open(record.Local)
	if err != nil {
		return "", err
	}
	defer source.Close()
	current, err := source.Stat()
	if err != nil || !os.SameFile(info, current) {
		return "", errors.New("本地文件已变化，请重新选择文件")
	}
	// Only record contiguous acknowledgements, never the highest offset sent.
	// A missing checkpoint falls back to full verification of the partial.
	checkpoint := file + ".offset"
	confirmed := int64(-1)
	if data, readErr := os.ReadFile(checkpoint); readErr == nil {
		if n, parseErr := strconv.ParseInt(string(data), 10, 64); parseErr == nil && n >= 0 && n <= record.Size {
			confirmed = n
		}
	}
	var last time.Time
	ack := int64(-1)
	saveOffset := func() {
		_ = os.WriteFile(checkpoint, []byte(strconv.FormatInt(ack, 10)), 0600)
		last = time.Now()
	}
	remote, err := c.ResumeUploadFrom(ctx, record.Server, record.Directory, requestID, info.Name(), source, record.Size, record.Modified, confirmed, func(done, total int64, speed float64) {
		ack = done
		if total >= 1<<20 && time.Since(last) >= 2*time.Second {
			saveOffset()
		}
		a.emit("download:progress", map[string]any{"requestId": requestID, "stage": "uploading", "transferred": done, "total": total, "bytesPerSecond": speed})
	})
	if err == nil {
		_ = removeUploadRecord(record, file)
	} else if ack >= 0 {
		saveOffset()
	}
	return remote, err
}

func (a *App) ForgetUpload(id, requestID string, removePartial bool) error {
	_, finish, err := a.beginFileOperation(requestID)
	if err != nil {
		return err
	}
	defer finish()
	record, file, err := a.loadUpload(requestID)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if removePartial {
		c, err := a.boundClient(id)
		if err != nil {
			return err
		}
		if err = c.DiscardUpload(record.Server, record.Directory, requestID); err != nil {
			return err
		}
	}
	return removeUploadRecord(record, file)
}
