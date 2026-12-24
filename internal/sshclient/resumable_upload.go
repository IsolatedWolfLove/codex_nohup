package sshclient

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strings"
	"time"

	"github.com/pkg/sftp"
)

// Bind every operation to the SFTP channel on the verified SSH connection. A
// reconnect under the same alias must not redirect a queued write or removal.
func (c *Client) uploadTarget(ctx context.Context, server, dir, id string) (*transferChannel, string, *connection, error) {
	conn, err := c.current()
	if err != nil {
		return nil, "", nil, err
	}
	if conn.local || server == "" || conn.sourceIdentity() != server || !temporaryID(id) || dir == "" {
		return nil, "", nil, errors.New("上传来源或目标服务器已变化")
	}
	ftp, err := conn.transferChannel(ctx, false)
	if err != nil {
		return nil, "", nil, err
	}
	started := time.Now()
	root, err := ftp.RealPath(dir)
	conn.policy.observeRTT(time.Since(started))
	if err != nil || root != dir {
		ftp.close()
		return nil, "", nil, errors.New("上传目录已变化，请重新选择")
	}
	return ftp, path.Join(root, ".nohop-upload-"+id+".part"), conn, nil
}

func (c *Client) DiscardUpload(server, dir, id string) error {
	ftp, part, _, err := c.uploadTarget(context.Background(), server, dir, id)
	if err != nil {
		return err
	}
	defer ftp.close()
	info, err := ftp.Lstat(part)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("远端临时文件类型已变化")
	}
	return ftp.Remove(part)
}

var errPrefixChanged = errors.New("续传内容不匹配，请移除任务后重新上传")

// Hash large partials on the same authenticated host. Only the digest crosses
// the network. Servers without a shell or a hash tool use SFTP comparison.
func uploadHashCommand(part string, windows bool) string {
	if windows {
		return psCommand("(Get-FileHash -Algorithm SHA256 -LiteralPath " + psQuote(part) + ").Hash")
	}
	return "sha256sum < " + quoteSh(part)
}

func remoteUploadHash(ctx context.Context, conn *connection, part string) []byte {
	session, err := conn.client.NewSession()
	if err != nil {
		return nil
	}
	defer session.Close()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { _ = session.Close() })
	defer stop()
	stdout, err := session.StdoutPipe()
	if err != nil || session.Start(uploadHashCommand(part, conn.info.Platform == "windows")) != nil {
		return nil
	}
	out, err := io.ReadAll(io.LimitReader(stdout, 128))
	if err != nil || len(out) >= 128 || session.Wait() != nil {
		return nil
	}
	fields := strings.Fields(string(out))
	if len(fields) != 1 && !(len(fields) == 2 && fields[1] == "-") {
		return nil
	}
	digest, err := hex.DecodeString(fields[0])
	if err != nil || len(digest) != sha256.Size {
		return nil
	}
	return digest
}

func verifyUploadPrefix(ctx context.Context, conn *connection, part string, f *sftp.File, source io.Reader, offset int64) error {
	if offset >= 1<<20 {
		digest := remoteUploadHash(ctx, conn, part)
		if err := ctx.Err(); err != nil {
			return err
		}
		if digest != nil {
			local := sha256.New()
			for remaining := offset; remaining > 0; {
				if err := ctx.Err(); err != nil {
					return err
				}
				n, err := io.CopyN(local, source, min(remaining, 4<<20))
				if err != nil {
					return err
				}
				remaining -= n
			}
			if !bytes.Equal(local.Sum(nil), digest) {
				return errPrefixChanged
			}
			return nil
		}
	}
	n, err := f.WriteTo(&comparePrefix{source: source})
	if err != nil {
		return err
	}
	if n != offset {
		return errors.New("校验期间远端临时文件大小发生变化")
	}
	return nil
}

type comparePrefix struct {
	source io.Reader
	buf    []byte
}

func (v *comparePrefix) Write(p []byte) (int, error) {
	if len(v.buf) < len(p) {
		v.buf = make([]byte, len(p))
	}
	buf := v.buf[:len(p)]
	if _, err := io.ReadFull(v.source, buf); err != nil || !bytes.Equal(p, buf) {
		return 0, errPrefixChanged
	}
	return len(p), nil
}

func noExistingFile(ftp *sftp.Client, remote string) error {
	_, err := ftp.Lstat(remote)
	if os.IsNotExist(err) {
		return nil
	}
	if err == nil {
		return errors.New("目标已存在，同名文件不会覆盖")
	}
	return err
}

// Only used for files selected by the native picker. Terminal drops retain
// their one-shot behavior and never leave resumable partial files.
func (c *Client) ResumeUpload(ctx context.Context, server, dir, id, name string, source *os.File, size, modified int64, progress func(int64, int64, float64)) (string, error) {
	return c.ResumeUploadFrom(ctx, server, dir, id, name, source, size, modified, -1, progress)
}

// confirmed is the contiguous byte count acknowledged before interruption.
// A later WriteAt may have extended the file across a gap. Never trust its
// length alone, and never overwrite any mismatching confirmed bytes.
func (c *Client) ResumeUploadFrom(ctx context.Context, server, dir, id, name string, source *os.File, size, modified, confirmed int64, progress func(int64, int64, float64)) (string, error) {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\\x00\r\n") {
		return "", errors.New("文件名无效")
	}
	sameFile := func() bool {
		info, err := source.Stat()
		return err == nil && info.Mode().IsRegular() && info.Size() == size && info.ModTime().UnixNano() == modified
	}
	if !sameFile() {
		return "", errors.New("本地文件已变化，请重新选择")
	}
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	ftp, part, conn, err := c.uploadTarget(ctx, server, dir, id)
	if err != nil {
		return "", err
	}
	defer ftp.close()

	remote := path.Join(dir, name)
	if remote == part {
		return "", errors.New("文件名与缓存冲突")
	}
	if err := noExistingFile(ftp.Client, remote); err != nil {
		return "", err
	}
	flags := os.O_RDWR | os.O_CREATE | os.O_EXCL
	var offset int64
	if info, err := ftp.Lstat(part); err == nil {
		if !info.Mode().IsRegular() || info.Size() > size {
			return "", errors.New("远端临时文件已变化，请移除任务后重试")
		}
		offset, flags = info.Size(), os.O_RDWR
	} else if !os.IsNotExist(err) {
		return "", err
	}
	f, err := ftp.OpenFile(part, flags)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if flags&os.O_CREATE != 0 && conn.info.Platform != "windows" {
		if err := f.Chmod(0600); err != nil {
			return "", err
		}
	}
	if offset > 0 {
		partialSize := offset
		if err := verifyUploadPrefix(ctx, conn, part, f, source, offset); err != nil {
			if !errors.Is(err, errPrefixChanged) || confirmed < 0 || confirmed >= offset {
				return "", err
			}
			if _, err := source.Seek(0, io.SeekStart); err != nil {
				return "", err
			}
			// Verify the committed prefix separately, then replace only the
			// speculative tail. No truncation or unverified skip is needed.
			if _, err := io.CopyN(&comparePrefix{source: source}, io.NewSectionReader(f, 0, confirmed), confirmed); err != nil {
				return "", err
			}
			offset = confirmed
		}
		if info, err := f.Stat(); err != nil || info.Size() != partialSize {
			return "", errors.New("校验期间远端临时文件大小发生变化")
		}
	}
	writer := &downloadWriter{total: size, transferred: offset, initial: offset, started: time.Now(), progress: progress}
	writer.report(true)
	err = conn.streamBulk(ctx, f, part, nil, offset, size, source, writer)
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if err != nil {
		return "", fmt.Errorf("上传中断：%w", err)
	}
	if writer.transferred != size || !sameFile() {
		return "", errors.New("上传期间本地文件已变化，请重新选择")
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	info, err := ftp.Lstat(part)
	if err != nil || !info.Mode().IsRegular() || info.Size() != size {
		return "", errors.New("远端临时文件不完整")
	}
	if err = noExistingFile(ftp.Client, remote); err != nil {
		return "", err
	}
	if err = ctx.Err(); err != nil {
		return "", err
	}
	// OpenSSH's hardlink extension publishes only if the name is unused. On
	// other servers SFTP v3 RENAME also specifies fail-if-destination-exists.
	if _, ok := ftp.HasExtension("hardlink@openssh.com"); ok {
		if err = ftp.Link(part, remote); err == nil {
			_ = ftp.Remove(part)
		}
	} else {
		err = ftp.Rename(part, remote)
	}
	if err != nil {
		return "", fmt.Errorf("无法完成上传，同名文件不会覆盖：%w", err)
	}
	writer.report(true)
	return remote, nil
}
