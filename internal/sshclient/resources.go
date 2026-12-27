package sshclient

import (
	"bufio"
	"context"
	_ "embed"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

//go:embed monitor.sh
var linuxResources string

//go:embed monitor.ps1
var windowsResources string

type DiskUsage struct {
	Name  string `json:"name"`
	Total uint64 `json:"total"`
	Used  uint64 `json:"used"`
	Free  uint64 `json:"free"`
}

type GPUUsage struct {
	Name        string   `json:"name"`
	Utilization *float64 `json:"utilization"`
	Used        uint64   `json:"used"`
	Total       uint64   `json:"total"`
	Temperature *float64 `json:"temperature"`
	Power       *float64 `json:"power"`
}

type NetworkUsage struct {
	Name     string   `json:"name"`
	Received uint64   `json:"received"`
	Sent     uint64   `json:"sent"`
	RX       *float64 `json:"rx"`
	TX       *float64 `json:"tx"`
}

type ResourceSample struct {
	CPU       *float64       `json:"cpu"`
	Cores     uint64         `json:"cores"`
	Uptime    float64        `json:"uptime"`
	Load      []float64      `json:"load"`
	Memory    uint64         `json:"memory"`
	Available uint64         `json:"available"`
	Swap      uint64         `json:"swap"`
	SwapFree  uint64         `json:"swapFree"`
	Disks     []DiskUsage    `json:"disks"`
	GPUs      []GPUUsage     `json:"gpus"`
	Network   []NetworkUsage `json:"network"`
	Read      *float64       `json:"read"`
	Write     *float64       `json:"write"`
}

type counters struct {
	at          time.Time
	total, idle uint64
	read, write uint64
	hasIO       bool
	net         map[string]NetworkUsage
}

func optionalNumber(s string) *float64 {
	value, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil || math.IsInf(value, 0) || math.IsNaN(value) {
		return nil
	}
	return &value
}

func rate(current, previous uint64, elapsed float64) *float64 {
	if current < previous || elapsed <= 0 {
		return nil
	}
	value := float64(current-previous) / elapsed
	return &value
}

func gpuUsage(line string) (GPUUsage, bool) {
	reader := csv.NewReader(strings.NewReader(line))
	reader.TrimLeadingSpace = true
	fields, err := reader.Read()
	if err != nil || len(fields) != 6 {
		return GPUUsage{}, false
	}
	memory := func(s string) uint64 {
		if n := optionalNumber(s); n != nil && *n > 0 && *n < 1<<40 {
			return uint64(*n * 1048576)
		}
		return 0
	}
	return GPUUsage{fields[0], optionalNumber(fields[1]), memory(fields[2]), memory(fields[3]), optionalNumber(fields[4]), optionalNumber(fields[5])}, true
}

var (
	errResourceEOF     = errors.New("采样通道提前关闭，未收到完整数据")
	errResourceTimeout = errors.New("资源采样超过 12 秒，请检查服务器负载或磁盘、GPU 查询是否卡住")
	errResourceStopped = errors.New("资源监控已关闭")
)

func readResources(scanner *bufio.Scanner, prev *counters, now time.Time) (ResourceSample, error) {
	result := ResourceSample{Disks: []DiskUsage{}, GPUs: []GPUUsage{}, Network: []NetworkUsage{}, Load: []float64{}}
	next := counters{at: now, net: map[string]NetworkUsage{}}
	elapsed := now.Sub(prev.at).Seconds()
	for n := 0; scanner.Scan(); n++ {
		if n >= 256 {
			return ResourceSample{}, errors.New("单次资源采样超过 256 行，请检查设备数量或登录脚本输出")
		}
		line := scanner.Text()
		if line == "end" {
			if result.Memory == 0 || result.Cores == 0 || next.total == 0 {
				return ResourceSample{}, errors.New("无法读取 CPU 或内存，请检查服务器的系统统计接口")
			}
			if prev.total != 0 && next.total > prev.total && next.idle >= prev.idle {
				idle := float64(next.idle-prev.idle) / float64(next.total-prev.total)
				percent := max(0, min(100, 100*(1-idle)))
				result.CPU = &percent
			}
			if prev.hasIO && next.hasIO {
				result.Read = rate(next.read, prev.read, elapsed)
				result.Write = rate(next.write, prev.write, elapsed)
			}
			*prev = next
			return result, nil
		}
		f := strings.Fields(line)
		if len(f) < 2 {
			continue
		}
		num := func(i int) uint64 { value, _ := strconv.ParseUint(f[i], 10, 64); return value }
		switch {
		case f[0] == "uptime":
			if v := optionalNumber(f[1]); v != nil {
				result.Uptime = *v
			}
		case f[0] == "load" && len(f) == 4:
			for _, s := range f[1:] {
				if v := optionalNumber(s); v != nil {
					result.Load = append(result.Load, *v)
				}
			}
		case f[0] == "cpu" && len(f) == 4:
			next.total, next.idle, result.Cores = num(1), num(2), num(3)
		case f[0] == "mem" && len(f) == 5:
			result.Memory, result.Available, result.Swap, result.SwapFree = num(1), num(2), num(3), num(4)
		case f[0] == "io" && len(f) == 3:
			next.read, next.write, next.hasIO = num(1), num(2), true
		case f[0] == "net" && len(f) >= 4:
			item := NetworkUsage{Name: strings.Join(f[3:], " "), Received: num(1), Sent: num(2)}
			if old, ok := prev.net[item.Name]; ok {
				item.RX, item.TX = rate(item.Received, old.Received, elapsed), rate(item.Sent, old.Sent, elapsed)
			}
			next.net[item.Name] = item
			result.Network = append(result.Network, item)
		case f[0] == "disk" && len(f) >= 5 && num(1) > 0:
			result.Disks = append(result.Disks, DiskUsage{strings.Join(f[4:], " "), num(1), num(2), num(3)})
		case strings.HasPrefix(line, "gpu "):
			if item, ok := gpuUsage(line[4:]); ok {
				result.GPUs = append(result.GPUs, item)
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return ResourceSample{}, err
	}
	return ResourceSample{}, errResourceEOF
}

// A channel is opened by the first request only. Its shell waits on stdin,
// producing neither measurements nor traffic until the UI asks for one.
// An idle timeout also removes the channel if the WebView goes away.
type resourceChannel struct {
	ctx     context.Context
	cancel  context.CancelCauseFunc
	key     string
	session *ssh.Session
	input   io.WriteCloser
	scanner *bufio.Scanner
	prev    counters
	busy    bool
	expiry  *time.Timer
}

func (conn *connection) closeResources(key string, expired *time.Timer) {
	conn.resourceMu.Lock()
	ch := conn.resources
	if ch == nil || (key != "" && ch.key != key) || (expired != nil && ch.expiry != expired) {
		conn.resourceMu.Unlock()
		return
	}
	cause := errResourceStopped
	if expired != nil && ch.busy {
		cause = errResourceTimeout
	}
	conn.finishResourcesLocked(ch, cause)
}

// Caller holds resourceMu. Detach before closing to keep cancellation from
// blocking a new panel and to avoid closing a replacement with the same key.
func (conn *connection) finishResourcesLocked(ch *resourceChannel, cause error) {
	conn.resources = nil
	ch.expiry.Stop()
	ch.cancel(cause)
	session := ch.session
	conn.resourceMu.Unlock()
	if session != nil {
		_ = session.Close()
	}
}

func (conn *connection) expireResources(ch *resourceChannel, delay time.Duration) {
	if ch.expiry != nil {
		ch.expiry.Stop()
	}
	var timer *time.Timer
	timer = time.AfterFunc(delay, func() {
		conn.resourceMu.Lock()
		expired := timer
		conn.resourceMu.Unlock()
		conn.closeResources(ch.key, expired)
	})
	ch.expiry = timer
}

func linuxResourceCommand(script string) string {
	// go:embed preserves checkout bytes. A Windows CR after "do" is part
	// of the token in POSIX sh, so the shell would exit before any sample.
	return "exec sh -c " + quoteSh(strings.ReplaceAll(script, "\r\n", "\n"))
}

func (conn *connection) startResources(ch *resourceChannel) error {
	s, err := conn.newSession(ch.ctx)
	if err != nil {
		return err
	}
	in, err := s.StdinPipe()
	if err != nil {
		_ = s.Close()
		return err
	}
	out, err := s.StdoutPipe()
	if err != nil {
		_ = s.Close()
		return err
	}
	conn.resourceMu.Lock()
	if conn.resources != ch {
		conn.resourceMu.Unlock()
		_ = s.Close()
		return errResourceStopped
	}
	ch.session, ch.input, ch.scanner = s, in, bufio.NewScanner(out)
	conn.resourceMu.Unlock()
	ch.scanner.Buffer(make([]byte, 4096), 16*1024)
	command := linuxResourceCommand(linuxResources)
	if conn.info.Platform == "windows" {
		command = psCommand(windowsResources)
	}
	return s.Start(command)
}

// Only the read-only sample may be repeated, once, within its original
// deadline. A stopped panel or a timed out sample must not reopen a channel.
func (conn *connection) collectResources(ch *resourceChannel) (ResourceSample, error) {
	for attempt := 0; ; attempt++ {
		if ch.session == nil || attempt > 0 {
			if err := conn.startResources(ch); err != nil {
				return ResourceSample{}, err
			}
		}
		_, err := io.WriteString(ch.input, "sample\n")
		var sample ResourceSample
		if err == nil {
			sample, err = readResources(ch.scanner, &ch.prev, time.Now())
		}
		truncated := errors.Is(err, errResourceEOF) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrClosedPipe)
		if !truncated || attempt > 0 || ch.ctx.Err() != nil {
			if truncated {
				err = errResourceEOF
			}
			return sample, err
		}
		_ = ch.session.Close()
		ch.prev = counters{}
	}
}

func (c *Client) SampleResources(key string) (ResourceSample, error) {
	sample, err := c.sampleResources(key)
	if err != nil && !errors.Is(err, errResourceStopped) && c.emit != nil {
		c.emit(TerminalEvent{Type: "resource-error", Message: err.Error()})
	}
	return sample, err
}

func (c *Client) sampleResources(key string) (ResourceSample, error) {
	conn, err := c.current()
	if err != nil {
		return ResourceSample{}, err
	}
	if conn.local || key == "" || len(key) > 100 {
		return ResourceSample{}, errors.New("请选择已连接的 SSH 服务器")
	}
	conn.resourceMu.Lock()
	ch := conn.resources
	if ch != nil && (ch.key != key || ch.busy) {
		conn.resourceMu.Unlock()
		return ResourceSample{}, errors.New("正在进行其他资源采样")
	}
	if ch == nil {
		ctx, cancel := context.WithCancelCause(context.Background())
		ch = &resourceChannel{key: key, ctx: ctx, cancel: cancel}
		conn.resources = ch
	}
	ch.busy = true
	conn.expireResources(ch, 12*time.Second)
	conn.resourceMu.Unlock()

	// Session.Close does not guarantee that a stalled peer will send EOF.
	// Let the caller return immediately when the timer or the UI cancels.
	type outcome struct {
		sample ResourceSample
		err    error
	}
	done := make(chan outcome, 1)
	go func() {
		sample, err := conn.collectResources(ch)
		done <- outcome{sample, err}
	}()
	var result outcome
	select {
	case <-ch.ctx.Done():
		return ResourceSample{}, context.Cause(ch.ctx)
	case result = <-done:
	}
	conn.resourceMu.Lock()
	if conn.resources != ch {
		conn.resourceMu.Unlock()
		return ResourceSample{}, context.Cause(ch.ctx)
	}
	if result.err != nil {
		conn.finishResourcesLocked(ch, result.err)
		return ResourceSample{}, fmt.Errorf("资源采样失败：%w", result.err)
	}
	ch.busy = false
	conn.expireResources(ch, 5*time.Second)
	conn.resourceMu.Unlock()
	return result.sample, nil
}

func (c *Client) StopResources(key string) {
	if conn, err := c.current(); err == nil && key != "" {
		conn.closeResources(key, nil)
	}
}
