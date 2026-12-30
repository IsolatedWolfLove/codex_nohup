package sshclient

import (
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

var sessionName = regexp.MustCompile(`^[\p{L}\p{M}\p{N}_.-]+$`)
var screenSession = regexp.MustCompile(`^\s*(\d+\.[^\t]+?)\s+\(`)
var tmuxSession = regexp.MustCompile(`^(.+)\|(\d+)\|(\d+)\|(\d+)$`)

// Never silently alias two user names or rewrite the name advertised by
// list-sessions. In particular, tmux rewrites dots and colons on creation.
func validateSessionName(backend, name string, existing bool) error {
	if name == "" || strings.ContainsAny(name, "\x00\r\n") || !utf8.ValidString(name) {
		return errors.New("会话名称无效")
	}
	if existing && (backend == "tmux" || (backend == "screen" && !strings.HasPrefix(name, "-"))) {
		return nil // Quoted exact targets can include spaces and be longer than new names.
	}
	if !sessionName.MatchString(name) || strings.HasPrefix(name, "-") {
		return errors.New("会话名称仅支持中英文等文字、数字、下划线、短横线和点，不能以短横线开头")
	}
	if !existing && utf8.RuneCountInString(name) > 60 {
		return errors.New("会话名称不能超过 60 个字符")
	}
	if backend == "tmux" && strings.Contains(name, ".") {
		return errors.New("tmux 会将名称中的点改成下划线，请使用下划线")
	}
	return nil
}

func quoteSh(s string) string { return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'" }
func psQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
func psCommand(s string) string {
	units := utf16.Encode([]rune(s))
	b := make([]byte, len(units)*2)
	for i, v := range units {
		binary.LittleEndian.PutUint16(b[i*2:], v)
	}
	return "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + base64.StdEncoding.EncodeToString(b)
}

const (
	windowsProbe = "cmd.exe /d /c echo nohop-windows"
	supportProbe = "if command -v tmux >/dev/null 2>&1; then echo tmux; elif command -v screen >/dev/null 2>&1; then echo screen; else echo none; fi"
)

func parseBackend(s string) string {
	f := strings.Fields(s)
	if len(f) > 0 {
		v := f[len(f)-1]
		if v == "tmux" || v == "screen" {
			return v
		}
	}
	return "none"
}
func listCommand(backend string) string {
	// Keep diagnostics in the reply even on the shared scroll channel. A
	// failed listing must never look like a successful, empty session list.
	if backend == "tmux" {
		return "LC_ALL=C tmux -u list-sessions -F " + quoteSh("#{session_name}|#{session_windows}|#{session_attached}|#{session_created}") + " 2>&1"
	}
	if backend == "screen" {
		return "LC_ALL=C screen -ls 2>&1"
	}
	return ""
}
func parseSessions(backend string, reply commandResult) ([]PersistentSession, error) {
	result := []PersistentSession{}
	output := strings.TrimSpace(reply.stdout)
	if reply.code != 0 {
		// Both tools normally exit 1 when the last session disappears.
		if reply.code == 1 && !strings.Contains(output, "\n") {
			if backend == "tmux" && (strings.HasPrefix(output, "no server running on ") || output == "no sessions" ||
				strings.HasPrefix(output, "error connecting to ") && strings.HasSuffix(output, " (No such file or directory)")) {
				return result, nil
			}
			if backend == "screen" && strings.HasPrefix(output, "No Sockets found in ") {
				return result, nil
			}
		}
		return nil, fmt.Errorf("读取会话失败（%d）：%s", reply.code, strings.TrimSpace(output+" "+reply.stderr))
	}
	for _, line := range strings.Split(strings.ReplaceAll(reply.stdout, "\r\n", "\n"), "\n") {
		if backend == "tmux" {
			if line == "" {
				continue
			}
			f := tmuxSession.FindStringSubmatch(line)
			if f == nil {
				return nil, errors.New("无法识别 tmux 会话列表")
			}
			w, _ := strconv.Atoi(f[2])
			a, _ := strconv.Atoi(f[3])
			c, _ := strconv.ParseInt(f[4], 10, 64)
			result = append(result, PersistentSession{Name: f[1], Windows: w, Attached: a > 0, CreatedAt: c, Backend: backend})
		}
		if backend == "screen" {
			m := screenSession.FindStringSubmatch(line)
			if m != nil {
				result = append(result, PersistentSession{Name: m[1], Attached: strings.Contains(strings.ToLower(line), "(attached)"), Backend: backend})
			}
		}
	}
	if backend == "screen" && len(result) == 0 {
		return nil, errors.New("无法识别 screen 会话列表")
	}
	return result, nil
}
func posixShellDirExpr(cwd string) string {
	if cwd == "" || cwd == "~" {
		return ""
	}
	if strings.HasPrefix(cwd, "~/") {
		return "\"$HOME/\"" + quoteSh(strings.TrimPrefix(cwd, "~/"))
	}
	if strings.HasPrefix(cwd, "/") {
		return quoteSh(cwd)
	}
	return "\"$HOME/\"" + quoteSh(cwd)
}

func attachCommand(backend, name, cwd string) (string, error) {
	return sessionCommand(backend, name, cwd, false)
}

// Recovery must never create a replacement if a server session disappears
// between list-sessions and attach.
func sessionCommand(backend, name, cwd string, existingOnly bool) (string, error) {
	if err := validateSessionName(backend, name, existingOnly); err != nil {
		return "", err
	}
	if existingOnly {
		switch backend {
		case "tmux":
			return "exec tmux -u attach-session -t " + quoteSh("="+name), nil
		case "screen":
			return "exec screen -x " + quoteSh(name), nil
		}
	}
	cwd = strings.TrimSpace(cwd)
	dirExpr := posixShellDirExpr(cwd)
	cd := ""
	if cwd == "~" {
		cd = `cd "$HOME" && `
	} else if dirExpr != "" {
		cd = "cd " + dirExpr + " && "
	}
	switch backend {
	case "tmux":
		dir := ""
		if dirExpr != "" {
			dir = " -c " + dirExpr
		}
		// Hide tmux's default green status bar for this session, including reattachments.
		// Keep new-session attached so its initial size comes from the client PTY.
		target := quoteSh("=" + name)
		status := "set-option -t " + quoteSh(name) + " status off"
		return "if tmux has-session -t " + target + " 2>/dev/null; then exec tmux -u " + status + " \\; attach-session -t " + target + "; else " + cd + "exec tmux -u new-session -s " + quoteSh(name) + dir + " \\; " + status + "; fi", nil
	case "screen":
		return cd + "exec screen -xRR -S " + quoteSh(name), nil
	}
	return "", errors.New("远端未安装 tmux 或 screen")
}
func killCommand(backend, name string) (string, error) {
	if backend == "tmux" {
		return "tmux kill-session -t " + quoteSh("="+name), nil
	}
	if backend == "screen" {
		return "screen -S " + quoteSh(name) + " -X quit", nil
	}
	return "", errors.New("当前后端不支持结束会话")
}
func dimension(v, fallback int) int {
	if v < 1 || v > 500 {
		return fallback
	}
	return v
}
