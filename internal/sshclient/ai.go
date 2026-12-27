package sshclient

import (
	"bufio"
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

//go:embed ai_config.py
var aiConfig string

//go:embed ai_hook.py
var aiHook string

type AIIntegration struct {
	Tool    string `json:"tool"`
	Found   bool   `json:"found"`
	Enabled bool   `json:"enabled"`
	Error   string `json:"error,omitempty"`
}

func validTool(tool string) bool { return tool == "codex" || tool == "claude" || tool == "agy" }

// A private datagram socket per attached client avoids tmux passthrough,
// disk-backed event logs, and polling a new SSH session every few seconds.
const aiListener = `
import os, select, socket, sys, uuid
os.chdir(os.path.expanduser("~/.local/share/nohop-codex/hooks"))
os.umask(0o077)
path = "watch-" + uuid.uuid4().hex + ".sock"
with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
    sock.bind(path)
    try:
        print("ready", flush=True)
        while True:
            inputs, _, _ = select.select([sock, sys.stdin], [], [])
            if sys.stdin in inputs:
                break
            data = sock.recv(1024)
            if b"\n" not in data:
                sys.stdout.buffer.write(data + b"\n")
                sys.stdout.buffer.flush()
    finally:
        os.unlink(path)
`

// ConfigureAI serializes configuration changes per connection. A probe reads only
// installation flags, never the user's hook commands, prompts or server credentials.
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
	if action != "probe" && !validTool(tool) {
		return nil, errors.New("未知的 AI 工具")
	}
	cmd := "python3 -I -c " + quoteSh(aiConfig) + " " + quoteSh(action) + " " + quoteSh(tool)
	switch action {
	case "install":
		cmd += " " + quoteSh(base64.StdEncoding.EncodeToString([]byte(aiHook)))
	case "remove", "probe", "test":
	default:
		return nil, errors.New("未知的 AI 工具操作")
	}
	result, err := conn.execAICommand(cmd)
	if err != nil {
		return nil, err
	}
	var items []AIIntegration
	if err = json.Unmarshal([]byte(strings.TrimSpace(result.stdout)), &items); err != nil {
		return nil, errors.New("无法读取集成状态，请检查 Python 3 和登录脚本")
	}
	enabled, testable := false, false
	for _, i := range items {
		if i.Enabled && i.Error == "" {
			enabled = true
			if i.Tool == tool {
				testable = true
			}
		}
	}
	if !enabled && conn.aiCancel != nil {
		conn.aiCancel()
		conn.aiCancel = nil
	}
	if enabled && conn.aiCancel == nil {
		if err = c.startAIListener(conn); err != nil {
			return items, err
		}
	}
	if action == "test" {
		if !testable || name == "" {
			return nil, errors.New("请启用集成并选择此服务器的终端")
		}
		_, err = conn.execAICommand("python3 -I \"$HOME/.local/share/nohop-codex/hooks/" + tool + ".py\" " + tool + " " + quoteSh(name))
	}
	return items, err
}

func (conn *connection) execAICommand(cmd string) (commandResult, error) {
	if conn.local {
		return checked(execConnectionCommand(conn, cmd))
	}
	session, err := conn.newAISession()
	if err != nil {
		return commandResult{}, err
	}
	return checked(runSessionCommand(context.Background(), session, cmd))
}

// Retry only the channel open. An install/remove command must never be replayed.
func (conn *connection) newAISession() (*ssh.Session, error) {
	for attempt := 0; ; attempt++ {
		session, err := conn.client.NewSession()
		var rejected *ssh.OpenChannelError
		if !errors.As(err, &rejected) || (rejected.Reason != ssh.ConnectionFailed && rejected.Reason != ssh.ResourceShortage) {
			return session, err
		}
		if attempt == 2 {
			return nil, fmt.Errorf("服务器拒绝新建 SSH 通道，可能已达会话上限。请关闭部分闲置标签或资源监控后重新检测。%w", err)
		}
		if !conn.scroll.releaseIdle() {
			conn.releaseIdleSFTP()
		}
		// The server may still be processing a previous channel's close.
		select {
		case <-conn.done:
			return nil, errors.New("原连接已关闭")
		case <-time.After(time.Duration(attempt+1) * 100 * time.Millisecond):
		}
	}
}

func (c *Client) startAIListener(conn *connection) error {
	ctx, cancel := context.WithCancel(context.Background())
	command := "exec python3 -I -u -c " + quoteSh(aiListener)
	var reader io.Reader
	var wait func() error
	var stop func()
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
		reader, wait, stop = out, cmd.Wait, func() { _ = stdin.Close() }
	} else {
		s, err := conn.newAISession()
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
		reader, wait, stop = out, s.Wait, func() { _ = stdin.Close(); _ = s.Close() }
	}
	ready := make(chan bool, 1)
	conn.aiGeneration++
	generation := conn.aiGeneration
	go func() {
		select {
		case <-conn.done:
		case <-ctx.Done():
		}
		stop()
	}()
	go func() {
		scanner := bufio.NewScanner(reader)
		scanner.Buffer(make([]byte, 2048), 2048)
		ok := scanner.Scan() && scanner.Text() == "ready"
		ready <- ok
		for ok && scanner.Scan() {
			if ctx.Err() == nil {
				c.dispatchAI(conn, scanner.Bytes())
			}
		}
		unexpected := ctx.Err() == nil
		cancel()
		_ = wait()
		conn.aiMu.Lock()
		if conn.aiGeneration == generation {
			conn.aiCancel = nil
			if ok && unexpected {
				c.emit(TerminalEvent{Type: "ai-offline"})
			}
		}
		conn.aiMu.Unlock()
	}()
	select {
	case ok := <-ready:
		if ok {
			conn.aiCancel = cancel
			return nil
		}
	case <-time.After(8 * time.Second):
	}
	cancel()
	return errors.New("AI 通知通道启动失败，请检查主机的 Python 3 和目录权限")
}

func (c *Client) dispatchAI(conn *connection, raw []byte) {
	var event []string
	if len(raw) > 1024 || json.Unmarshal(raw, &event) != nil || len(event) != 3 || !validTool(event[1]) {
		return
	}
	switch event[2] {
	case "running", "background", "waiting", "done", "failed", "cancelled", "test":
	default:
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn != conn {
		return
	}
	for _, t := range c.terminals {
		_, screenName, hasPID := strings.Cut(t.name, ".")
		if t.name == event[0] || (conn.info.Backend == "screen" && hasPID && screenName == event[0] && screenSession.MatchString(t.name)) {
			c.emit(TerminalEvent{Type: "ai", TerminalID: t.id, Tool: event[1], Phase: event[2]})
		}
	}
}
