package sshclient

import (
	"context"
	"errors"
	"io"
	"sync"
	"time"

	"github.com/pkg/sftp"
)

// Keep an SFTP packet at the protocol's usual 32 KiB. A download can have at
// most 2 MiB outstanding, an upload 512 KiB. Buffers are allocated on demand.
const (
	packetBytes = 32 << 10
	readWindow  = 64
	writeWindow = 16
)

type direction int

const (
	downstream direction = iota
	upstream
)

// Per SSH transport, including its proxy jump. The two directions can have
// very different capacities. Never carry samples across a reconnect.
type transferPolicy struct {
	mu        sync.Mutex
	mode      string
	lastInput time.Time
	rtt       time.Duration
	measured  time.Time
	spacing   [2]time.Duration
}

func (c *Client) SetTransferMode(mode string) error {
	if mode == "" || transferLimit(mode) == 0 {
		return errors.New("未知传输策略")
	}
	conn, err := c.current()
	if err != nil {
		return err
	}
	conn.policy.mu.Lock()
	conn.policy.mode = mode
	conn.policy.mu.Unlock()
	return nil
}

func (p *transferPolicy) input() {
	p.mu.Lock()
	p.lastInput = time.Now()
	p.mu.Unlock()
}

// Use the recent minimum so a queue behind a large download isn't mistaken
// for a longer link (which would increase the window even further).
func (p *transferPolicy) observeRTT(elapsed time.Duration) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if time.Since(p.measured) > time.Minute {
		p.spacing = [2]time.Duration{}
		p.rtt = 0
	}
	if p.rtt == 0 || elapsed < p.rtt {
		p.rtt, p.measured = elapsed, time.Now()
	}
}

func (p *transferPolicy) window(dir direction) int {
	p.mu.Lock()
	defer p.mu.Unlock()
	limit := readWindow
	if dir == upstream {
		limit = writeWindow
	}
	if p.mode == "throughput" {
		return limit
	}
	interactive := p.mode == "interactive" || time.Since(p.lastInput) < 3*time.Second
	interval := p.spacing[dir]
	if interval <= 0 || p.rtt == 0 || time.Since(p.measured) > time.Minute {
		if interactive {
			return 5
		}
		return min(16, limit)
	}
	// Bandwidth-delay product in packets plus one in transit and a scheduling slot.
	window := int((p.rtt+interval/2)/interval) + 2
	if !interactive {
		window += max(2, window/2)
	}
	return max(2, min(limit, window))
}

// Measure spacing across a burst, excluding the request's round trip. Later
// samples use sustained goodput and gradually follow changing link capacity.
func (p *transferPolicy) observePackets(dir direction, interval time.Duration, first bool) {
	if interval <= 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if prev := p.spacing[dir]; !first && prev > 0 {
		interval = (3*prev + interval) / 4
	}
	p.spacing[dir] = max(interval, time.Microsecond)
}

type transferPacket struct {
	buf      []byte
	ready    chan struct{}
	finished time.Time
	err      error
}

// Transfer known-length regular files in bounded, ordered windows. The client
// library's WriteTo fixes concurrency when a file opens. Using ReadAt/WriteAt
// lets us change it while typing, without re-opening the file. Only the owner
// reads the source, writes the destination and reports contiguous progress.
func (conn *connection) streamFile(ctx context.Context, file *sftp.File, offset, size int64, source io.Reader, writer *downloadWriter) error {
	return conn.streamPackets(ctx, []*sftp.File{file}, offset, size, source, writer)
}

// Packets may arrive out of order. Only advance progress after committing
// the entire prefix, so a download cache is always safe to resume by length.
func (conn *connection) streamPackets(ctx context.Context, files []*sftp.File, offset, size int64, source io.Reader, writer *downloadWriter) error {
	dir, limit := downstream, readWindow
	if source != nil {
		dir, limit = upstream, writeWindow
	}
	if offset < 0 || size < offset {
		return errors.New("无效的文件大小或续传位置")
	}
	var wg sync.WaitGroup
	defer wg.Wait()
	limit = min(256, limit*len(files))
	slots := make([]transferPacket, limit)
	lane := 0
	budget := func() int {
		return min(limit, conn.policy.window(dir)*min(len(files), conn.policy.parallelism()))
	}
	next, head, active := offset, 0, 0
	window := budget()
	probe, initial := window, true
	var first, last time.Time
	count := 0
	for next < size || active > 0 {
		for next < size && active < window {
			if err := ctx.Err(); err != nil {
				return err
			}
			slot := &slots[(head+active)%limit]
			if slot.ready == nil {
				slot.ready = make(chan struct{}, 1)
				slot.buf = make([]byte, min(packetBytes, size-next))
			}
			data := slot.buf[:min(int64(packetBytes), size-next)]
			if source != nil {
				if _, err := io.ReadFull(source, data); err != nil {
					return err
				}
			}
			pos := next
			file := files[lane]
			lane = (lane + 1) % len(files)
			wg.Go(func() {
				var n int
				if source == nil {
					n, slot.err = file.ReadAt(data, pos)
					if slot.err == io.EOF && n == len(data) {
						slot.err = nil
					}
					if slot.err == nil && n != len(data) {
						slot.err = io.ErrUnexpectedEOF
					}
				} else {
					n, slot.err = file.WriteAt(data, pos)
					if slot.err == nil && n != len(data) {
						slot.err = io.ErrShortWrite
					}
				}
				slot.finished = time.Now()
				slot.ready <- struct{}{}
			})
			next += int64(len(data))
			active++
		}
		slot := &slots[head]
		<-slot.ready
		if err := ctx.Err(); err != nil {
			return err
		}
		if slot.err != nil {
			return slot.err
		}
		n := min(int64(packetBytes), size-offset)
		if source == nil {
			written, err := writer.Write(slot.buf[:n])
			if err != nil {
				return err
			}
			if int64(written) != n {
				return io.ErrShortWrite
			}
		} else {
			writer.transferred += n
			writer.report(false)
		}
		offset += n
		head, active = (head+1)%limit, active-1
		if n == packetBytes {
			count++
			if first.IsZero() || slot.finished.Before(first) {
				first = slot.finished
			}
			if slot.finished.After(last) {
				last = slot.finished
			}
			if count >= probe && count > 1 {
				conn.policy.observePackets(dir, last.Sub(first)/time.Duration(count-1), initial)
				first, count, initial = last, 1, false
				probe = max(12, budget())
			}
		}
		window = budget()
	}
	return ctx.Err()
}
