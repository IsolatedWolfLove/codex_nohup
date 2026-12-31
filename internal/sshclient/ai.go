package sshclient

import (
	"bufio"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strings"
	"time"
)

//go:embed ai_checks.py
var aiChecks string

//go:embed ai_config.py
var aiInstaller string

var aiConfig = aiChecks + "\n" + aiInstaller

//go:embed ai_hook.py
var aiHook string

type AIIntegration struct {
	Tool            string `json:"tool"`
	Found           bool   `json:"found"`
	Enabled         bool   `json:"enabled"`
	Issue           string `json:"issue,omitempty"`
	UpdateError     string `json:"updateError,omitempty"`
	UpdateAvailable bool   `json:"updateAvailable,omitempty"`
	RepairToken     string `json:"repairToken,omitempty"`
	BackupName      string `json:"backupName,omitempty"`
	Error           string `json:"error,omitempty"`
}

func validTool(tool string) bool { return tool == "codex" || tool == "claude" || tool == "agy" }

// Live events, reconnect snapshots and heartbeats share one SSH channel.
//
//go:embed ai_listener.py
var aiListenerBody string

var aiListener = aiChecks + "\n" + aiListenerBody
var screenWithPID = regexp.MustCompile(`^\d+\.`)

// ConfigureAI serializes configuration changes per connection. The final
// argument is a session for test, or the last probe's file token for repair.
func (c *Client) ConfigureAI(action, tool, name string) ([]AIIntegration, error) {
	conn, err := c.current()
	if err != nil {
		return nil, err
	}
	if conn.info.Platform != "linux" {
		return nil, errors.New("自动安装目前支持 Linux 主机")
	}
	conn.aiMu.Lock()
	defer conn.aiMu.Unlock()
	if action != "probe" && action != "discover" && action != "sync" && !validTool(tool) {
		return nil, errors.New("未知的 AI 工具")
	}
	cmd := "python3 -I -c " + quoteSh(aiConfig) + " " + quoteSh(action) + " " + quoteSh(tool)
	switch action {
	case "discover":
		// Most new logins have no integration. Do not upload the installer,
		// require Python, or reclaim a terminal channel just to check.
		cmd = `if [ -d "$HOME/.local/share/nohop-codex/hooks" ] && command -v python3 >/dev/null 2>&1; then python3 -I -c ` +
			quoteSh(aiChecks+"\nprint(json.dumps([item for item in map(integration_status, configs) if item['enabled']]))") + "; else echo '[]'; fi"
	case "install", "sync", "repair":
		cmd += " " + quoteSh(base64.StdEncoding.EncodeToString([]byte(aiHook)))
		if action == "repair" {
			if _, err := hex.DecodeString(name); name != "missing" && (len(name) != 64 || err != nil) {
				return nil, errors.New("请先重新检测通知脚本")
			}
			cmd += " " + quoteSh(name)
		}
	case "remove", "probe", "test":
	default:
		return nil, errors.New("未知的 AI 工具操作")
	}
	var result commandResult
	if action == "discover" && !conn.local {
		result, err = checked(execCommandContext(context.Background(), conn.client, cmd))
	} else {
		result, err = checked(execConnectionCommand(conn, cmd))
	}
	if err != nil {
		return nil, err
	}
	var items []AIIntegration
	if err = json.Unmarshal([]byte(strings.TrimSpace(result.stdout)), &items); err != nil {
		return nil, errors.New("无法读取集成状态，请检查 Python 3 和登录脚本")
	}
	var enabled []string
	testable := false
	for _, i := range items {
		if i.Enabled && i.Error == "" && validTool(i.Tool) {
			enabled = append(enabled, i.Tool)
			if i.Tool == tool && i.Issue != "modified" {
				testable = true
			}
		}
	}
	tools := strings.Join(enabled, ",")
	if conn.aiCancel != nil && (tools != conn.aiTools || action == "install" || action == "repair") {
		conn.aiCancel()
		conn.aiCancel = nil
	}
	if tools != "" && conn.aiCancel == nil {
		if err = c.startAIListener(conn, tools); err != nil {
			return items, err
		}
	}
	if action == "test" {
		if !testable || name == "" {
			return nil, errors.New("请启用集成并选择此服务器的终端")
		}
		_, err = checked(execConnectionCommand(conn, "python3 -I \"$HOME/.local/share/nohop-codex/hooks/"+tool+".py\" "+tool+" "+quoteSh(name)))
	}
	return items, err
}

func (c *Client) startAIListener(conn *connection, tools string) error {
	ctx, cancel := context.WithCancel(context.Background())
	digest := sha256.Sum256([]byte(strings.ReplaceAll(aiHook, "\r\n", "\n")))
	command := "exec python3 -I -u -c " + quoteSh(aiListener) + " " + hex.EncodeToString(digest[:]) +
		" " + quoteSh(tools) + " " + quoteSh(conn.info.Backend)
	var reader io.Reader
	var wait func() error
	var stop func(bool)
	if conn.local {
		// Close stdin to allow Python to remove its socket on shutdown.
		cmd := localCommand(context.Background(), command)
		stdin, err := cmd.StdinPipe()
		if err != nil {
			cancel()
			return err
		}
		out, err := cmd.StdoutPipe()
		if err != nil {
			cancel()
			return err
		}
		if err = cmd.Start(); err != nil {
			cancel()
			return err
		}
		reader, wait, stop = out, cmd.Wait, func(hung bool) {
			_ = stdin.Close()
			if hung {
				_ = cmd.Process.Kill()
			}
		}
	} else {
		s, err := conn.newSession(ctx)
		if err != nil {
			cancel()
			return err
		}
		stdin, err := s.StdinPipe()
		if err != nil {
			cancel()
			_ = s.Close()
			return err
		}
		out, err := s.StdoutPipe()
		if err != nil {
			cancel()
			_ = s.Close()
			return err
		}
		if err = s.Start(command); err != nil {
			cancel()
			_ = s.Close()
			return err
		}
		reader, wait, stop = out, s.Wait, func(bool) { _ = stdin.Close(); _ = s.Close() }
	}
	ready := make(chan bool, 1)
	pulse := make(chan struct{}, 1)
	conn.aiGeneration++
	generation := conn.aiGeneration
	// Retire a stalled listener before closing the SSH channel. A peer that
	// never sends EOF must not block a new probe or keep its badges live.
	lost := func() {
		conn.aiMu.Lock()
		defer conn.aiMu.Unlock()
		if ctx.Err() != nil || conn.aiGeneration != generation {
			return
		}
		cancel()
		conn.aiCancel = nil
		select {
		case <-conn.done:
		default:
			c.emit(TerminalEvent{Type: "ai-offline", AIUpdate: &AIUpdate{InstanceID: conn.info.InstanceID}})
		}
	}
	go watchAIListener(ctx, conn.done, pulse, 75*time.Second, func(hung bool) {
		if hung {
			lost()
		}
		stop(hung)
	})
	go func() {
		scanner := bufio.NewScanner(reader)
		// Up to 684 records, with non-ASCII session names escaped by Python.
		scanner.Buffer(make([]byte, 2048), 1024*1024)
		ok := scanner.Scan() && scanner.Text() == "ready"
		ready <- ok
		for ok && scanner.Scan() {
			if ctx.Err() != nil {
				break
			}
			if c.dispatchAI(conn, scanner.Bytes()) {
				select {
				case pulse <- struct{}{}:
				default:
				}
			}
		}
		if ok {
			lost()
		} else {
			cancel()
		}
		_ = wait()
	}()
	select {
	case ok := <-ready:
		if ok {
			conn.aiCancel = cancel
			conn.aiTools = tools
			return nil
		}
	case <-time.After(8 * time.Second):
	}
	cancel()
	return errors.New("AI 通知通道启动失败，请检查主机的 Python 3 和目录权限")
}

// A connected SSH transport can outlive a stopped or wedged Python process.
// Only validated heartbeat frames extend the deadline, never terminal traffic.
func watchAIListener(ctx context.Context, done <-chan struct{}, pulse <-chan struct{}, timeout time.Duration, stop func(bool)) {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case <-done:
		case <-ctx.Done():
		case <-pulse:
			timer.Reset(timeout)
			continue
		case <-timer.C:
			stop(true)
			return
		}
		stop(false)
		return
	}
}

func validAIStatus(s AIStatus) bool {
	if !validTool(s.Tool) || s.SessionName == "" || len(s.SessionName) > 256 ||
		strings.ContainsAny(s.SessionName, "\x00\r\n\t") || len(s.EventID) != 32 ||
		s.At <= 0 || s.At > 8640000000000000 || s.Start < 0 || s.Start > s.At {
		return false
	}
	if _, err := hex.DecodeString(s.EventID); err != nil {
		return false
	}
	switch s.Phase {
	case "running", "background", "waiting", "done", "failed", "cancelled":
		return true
	}
	return false
}

func validAIHealth(health map[string]string) bool {
	if len(health) == 0 || len(health) > 3 {
		return false
	}
	for tool, code := range health {
		if !validTool(tool) {
			return false
		}
		switch code {
		case "ok", "config", "rules", "modified", "missing", "outdated", "runtime", "storage":
		default:
			return false
		}
	}
	return true
}

// dispatchAI returns true only for a snapshot or a periodic health check.
func (c *Client) dispatchAI(conn *connection, raw []byte) bool {
	var status AIStatus
	update := &AIUpdate{InstanceID: conn.info.InstanceID}
	if len(raw) > 0 && raw[0] == '{' {
		var frame struct {
			AIStatus
			Snapshot []AIStatus
			Health   map[string]string
		}
		if json.Unmarshal(raw, &frame) != nil {
			return false
		}
		if frame.Health != nil {
			if !validAIHealth(frame.Health) || len(frame.Snapshot) > 3*(128+100) {
				return false
			}
			kind := "ai-health"
			update.Health = frame.Health
			if frame.Snapshot != nil {
				kind = "ai-snapshot"
				for _, row := range frame.Snapshot {
					if validAIStatus(row) && frame.Health[row.Tool] != "" {
						update.Snapshot = append(update.Snapshot, row)
					}
				}
			}
			c.mu.Lock()
			defer c.mu.Unlock()
			if c.conn == conn {
				c.emit(TerminalEvent{Type: kind, AIUpdate: update})
			}
			return true
		}
		status = frame.AIStatus
		if !validAIStatus(status) {
			return false
		}
		update.EventID, update.At, update.Start = status.EventID, status.At, status.Start
	} else {
		// Observer events and earlier hooks use the original three-field format.
		var event []string
		if len(raw) > 1024 || json.Unmarshal(raw, &event) != nil || len(event) != 3 || !validTool(event[1]) ||
			event[0] == "" || strings.ContainsAny(event[0], "\x00\r\n\t") {
			return false
		}
		switch event[2] {
		case "idle":
			if event[1] != "codex" {
				return false
			}
		case "running", "background", "waiting", "done", "failed", "cancelled", "test":
		default:
			return false
		}
		status.SessionName, status.Tool, status.Phase = event[0], event[1], event[2]
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn != conn {
		return false
	}
	update.SessionName = status.SessionName
	event := TerminalEvent{Type: "ai", Tool: status.Tool, Phase: status.Phase, AIUpdate: update}
	matches := func(name string) bool {
		_, screenName, hasPID := strings.Cut(name, ".")
		return name == status.SessionName || (conn.info.Backend == "screen" && hasPID && screenName == status.SessionName && screenWithPID.MatchString(name))
	}
	// A parked route and its replacement PTY can overlap. Deliver once,
	// preferring the live PTY. A reconnect snapshot may precede every PTY.
	for _, t := range c.terminals {
		if matches(t.name) {
			event.TerminalID = t.id
			break
		}
	}
	if event.TerminalID == "" {
		for id, name := range c.parked {
			if matches(name) {
				event.TerminalID = id
				break
			}
		}
	}
	if event.TerminalID != "" || status.EventID != "" ||
		(status.Tool == "codex" && (status.Phase == "running" || status.Phase == "waiting" || status.Phase == "idle")) {
		c.emit(event)
	}
	return false
}
