package sshclient

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/pkg/sftp"
)

// Read the active pane on demand. Do not send pwd or any keystrokes to the
// user's shell (which may currently be running an interactive program).
func (c *Client) TerminalDirectory(id string) (string, error) {
	t := c.getTerminal(id)
	if t == nil {
		return "", errors.New("终端已关闭")
	}
	conn, err := c.current()
	if err != nil {
		return "", err
	}
	if conn.info.Backend != "tmux" {
		return "", errors.New("当前后端无法读取实时工作目录")
	}
	result, err := checked(execConnectionCommand(conn, "tmux display-message -p -t "+quoteSh("="+t.name+":")+" "+quoteSh("#{pane_current_path}")))
	if err != nil {
		return "", err
	}
	dir := strings.TrimSuffix(result.stdout, "\n")
	if !path.IsAbs(dir) || strings.ContainsAny(dir, "\x00\r\n") || !utf8.ValidString(dir) {
		return "", errors.New("无法读取 tmux 工作目录")
	}
	return dir, nil
}

const textLimit = 1024 * 1024

func textKind(name string) string {
	base := strings.ToLower(path.Base(name))
	if base == ".env" || strings.HasPrefix(base, ".env.") || base == "dockerfile" || base == "makefile" || base == ".gitignore" {
		return "text"
	}
	switch path.Ext(base) {
	case ".md", ".markdown":
		return "markdown"
	case ".txt", ".log", ".py", ".yaml", ".yml", ".json", ".jsonl", ".toml", ".ini", ".cfg", ".conf",
		".sh", ".bash", ".zsh", ".ts", ".tsx", ".js", ".jsx", ".go", ".rs", ".c", ".cpp", ".h", ".css", ".csv", ".env":
		return "text"
	}
	return ""
}

// Include the target, mode and full contents. SFTP modification times often
// have one-second precision, so size + mtime would miss same-length edits.
func textVersion(remote string, info os.FileInfo, content []byte) string {
	h := sha256.New()
	fmt.Fprintf(h, "%s\x00%d\x00%d\x00", remote, info.Mode(), info.ModTime().Unix())
	h.Write(content)
	return fmt.Sprintf("%x", h.Sum(nil))
}

func editableText(data []byte) bool {
	return len(data) <= textLimit && utf8.Valid(data) && !bytes.ContainsRune(data, 0)
}

func readTextVersion(ftp *sftp.Client, remote string) (os.FileInfo, string, error) {
	info, err := ftp.Lstat(remote)
	if err != nil {
		return nil, "", err
	}
	if !info.Mode().IsRegular() || info.Size() > textLimit {
		return nil, "", errors.New("只能编辑不超过 1 MiB 的普通文本文件，不支持符号链接")
	}
	file, err := ftp.Open(remote)
	if err != nil {
		return nil, "", err
	}
	defer file.Close()
	content, err := readSized(file, info.Size(), textLimit)
	if err != nil {
		return nil, "", err
	}
	if !editableText(content) {
		return nil, "", errors.New("仅支持 UTF-8 文本")
	}
	return info, textVersion(remote, info, content), nil
}

// Write a sibling file and replace only after a second version check. Never
// truncate the original if the network fails or atomic rename is unavailable.
func (c *Client) SaveTextFile(ctx context.Context, remote, version, text string) (string, error) {
	data := []byte(text)
	if textKind(remote) == "" || version == "" || !editableText(data) {
		return "", errors.New("请先完整预览可编辑的 UTF-8 文件，保存内容不能超过 1 MiB")
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	conn, err := c.current()
	if err != nil {
		return "", err
	}
	ftp, windows, err := conn.fileClient()
	if err != nil {
		return "", err
	}
	defer ftp.Close()
	stop := context.AfterFunc(ctx, func() { _ = ftp.Close() })
	defer stop()
	if windows {
		remote = strings.ReplaceAll(remote, `\`, "/")
	}
	if _, ok := ftp.HasExtension("posix-rename@openssh.com"); !ok {
		return "", errors.New("服务器不支持原子替换，原文件未修改")
	}
	if err = ctx.Err(); err != nil {
		return "", err
	}
	info, current, err := readTextVersion(ftp, remote)
	if err != nil {
		return "", err
	}
	changed := errors.New("远端文件已变化，请复制保留本地修改后重新加载")
	if version != current {
		return "", changed
	}
	temp := path.Join(path.Dir(remote), ".nohop-edit-"+uuid.NewString())
	f, err := ftp.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
	if err != nil {
		return "", err
	}
	defer func() {
		if temp != "" {
			conn.removePartial(ftp, temp)
		}
	}()
	if !windows {
		err = f.Chmod(0600)
	}
	if err == nil {
		err = conn.streamFile(ctx, f, 0, int64(len(data)), bytes.NewReader(data), &downloadWriter{})
	}
	if err == nil && !windows {
		err = f.Chmod(info.Mode().Perm())
	}
	saved, statErr := f.Stat()
	closeErr := f.Close()
	if err := errors.Join(err, statErr, closeErr, ctx.Err()); err != nil {
		return "", err
	}
	if saved.Size() != int64(len(data)) {
		return "", errors.New("写入不完整，原文件未修改")
	}
	_, current, err = readTextVersion(ftp, remote)
	if err != nil {
		return "", err
	}
	if version != current {
		return "", changed
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err = ftp.PosixRename(temp, remote); err != nil {
		return "", err
	}
	temp = ""
	return textVersion(remote, saved, data), nil
}
