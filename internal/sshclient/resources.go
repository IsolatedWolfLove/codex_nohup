package sshclient

import (
	"bufio"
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

func readResources(scanner *bufio.Scanner, prev *counters, now time.Time) (ResourceSample, error) {
	result := ResourceSample{Disks: []DiskUsage{}, GPUs: []GPUUsage{}, Network: []NetworkUsage{}, Load: []float64{}}
	next := counters{at: now, net: map[string]NetworkUsage{}}
	elapsed := now.Sub(prev.at).Seconds()
	for n := 0; n < 256 && scanner.Scan(); n++ {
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
	return ResourceSample{}, errors.New("服务器资源采集已中止")
}

// A channel is opened by the first request only. Its shell waits on stdin,
// producing neither measurements nor traffic until the UI asks for one.
// An idle timeout also removes the channel if the WebView goes away.
type resourceChannel struct {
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
	conn.resources = nil
	ch.expiry.Stop()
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

func (conn *connection) startResources(ch *resourceChannel) error {
	s, err := conn.client.NewSession()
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
		return errors.New("资源监控已关闭")
	}
	ch.session, ch.input, ch.scanner = s, in, bufio.NewScanner(out)
	conn.resourceMu.Unlock()
	ch.scanner.Buffer(make([]byte, 4096), 16*1024)
	command := "exec sh -c " + quoteSh(linuxResources)
	if conn.info.Platform == "windows" {
		command = psCommand(windowsResources)
	}
	return s.Start(command)
}

func (c *Client) SampleResources(key string) (ResourceSample, error) {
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
	first := ch == nil
	if first {
		ch = &resourceChannel{key: key}
		conn.resources = ch
	}
	ch.busy = true
	conn.expireResources(ch, 12*time.Second)
	conn.resourceMu.Unlock()
	if first {
		err = conn.startResources(ch)
	}
	if err == nil {
		_, err = io.WriteString(ch.input, "sample\n")
	}
	var sample ResourceSample
	if err == nil {
		sample, err = readResources(ch.scanner, &ch.prev, time.Now())
	}
	if err != nil {
		conn.closeResources(key, nil)
		return ResourceSample{}, fmt.Errorf("资源采样失败：%w", err)
	}
	conn.resourceMu.Lock()
	if conn.resources == ch {
		ch.busy = false
		conn.expireResources(ch, 5*time.Second)
	}
	conn.resourceMu.Unlock()
	return sample, nil
}

func (c *Client) StopResources(key string) {
	if conn, err := c.current(); err == nil && key != "" {
		conn.closeResources(key, nil)
	}
}
