package sshclient

import (
	"context"
	"errors"
	"io"
	"os"
	"sync"

	"github.com/pkg/sftp"
)

// Stripe only regular downloads and resumable uploads. Direct writes, editors
// and ZIP streams retain their original single-channel lifetimes.
const stripeSize = 16 << 20

type stripe struct {
	channel *transferChannel
	file    *sftp.File
}

func (conn *connection) openStripe(ctx context.Context, remote string, offset int64, expected os.FileInfo) *stripe {
	channel, err := conn.transferChannel(ctx, true)
	if err != nil || channel == nil {
		return nil
	}
	keep := false
	defer func() {
		if !keep {
			channel.close()
		}
	}()
	// Additional handles must refer to the same canonical path and file version.
	resolved, err := channel.RealPath(remote)
	if err != nil || resolved != remote {
		return nil
	}
	valid := func(info os.FileInfo, err error) bool {
		if err != nil || !info.Mode().IsRegular() {
			return false
		}
		if expected == nil {
			return info.Size() == offset
		}
		return info.Size() == expected.Size() && info.ModTime().Equal(expected.ModTime())
	}
	if !valid(channel.Lstat(remote)) {
		return nil
	}
	flags := os.O_RDONLY
	if expected == nil {
		flags = os.O_WRONLY
	}
	f, err := channel.OpenFile(remote, flags)
	if err != nil {
		return nil
	}
	if !valid(f.Stat()) {
		_ = f.Close()
		return nil
	}
	keep = true
	return &stripe{channel, f}
}

func (conn *connection) streamBulk(ctx context.Context, file *sftp.File, remote string, expected os.FileInfo, offset, size int64, source io.Reader, writer *downloadWriter) error {
	limit := min(conn.policy.parallelism(), 1+int((size-offset)/stripeSize))
	if conn.pool == nil || limit <= 1 {
		return conn.streamFile(ctx, file, offset, size, source, writer)
	}
	extras := make([]*stripe, limit-1)
	var wg sync.WaitGroup
	for i := range extras {
		wg.Go(func() { extras[i] = conn.openStripe(ctx, remote, offset, expected) })
	}
	wg.Wait()
	files := []*sftp.File{file}
	for _, s := range extras {
		if s != nil {
			files = append(files, s.file)
		}
	}
	err := conn.streamPackets(ctx, files, offset, size, source, writer)
	for _, s := range extras {
		if s == nil {
			continue
		}
		if err == nil && expected != nil {
			info, statErr := s.file.Stat()
			if statErr != nil {
				err = statErr
			} else if info.Size() != expected.Size() || !info.ModTime().Equal(expected.ModTime()) {
				err = errors.New("下载期间远端文件已变化，请重新下载")
			}
		}
		if closeErr := s.file.Close(); err == nil {
			err = closeErr
		}
		s.channel.close()
	}
	return err
}
