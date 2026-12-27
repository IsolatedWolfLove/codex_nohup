package sshclient

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

type TerminalScrollState struct {
	Lines    int `json:"lines"`
	Position int `json:"position"`
	Rows     int `json:"rows"`
}

type paneScrollState struct {
	TerminalScrollState
	pane   string
	offset int
	mode   bool
}

// Called with writeMu held. Escape or tmux bindings may already have left
// copy mode, so cancellation must not make the next keystroke fail.
func (t *terminal) leaveHistory(conn *connection) error {
	if t.scrollPane == "" || conn == nil {
		return nil
	}
	if !conn.local {
		if _, _, err := conn.scroll.request(conn.client, "cancel", t.scrollPane, 0); err == nil {
			t.scrollPane = ""
			return nil
		}
	}
	target := quoteSh(t.scrollPane)
	command := "tmux send-keys -X -t " + target + " cancel 2>/dev/null || true"
	if _, err := checked(execConnectionCommand(conn, command)); err != nil {
		return err
	}
	t.scrollPane = ""
	return nil
}

func parsePaneScrollState(output string) (paneScrollState, error) {
	fields := strings.Split(strings.TrimSpace(output), "|")
	if len(fields) != 5 || !strings.HasPrefix(fields[0], "%") {
		return paneScrollState{}, errors.New("无法读取 tmux 滚动位置")
	}
	if _, err := strconv.ParseUint(fields[0][1:], 10, 64); err != nil {
		return paneScrollState{}, errors.New("无效的 tmux 窗格")
	}
	values := make([]int, 4)
	for i, field := range fields[1:] {
		if field == "" && i == 1 {
			continue
		}
		value, err := strconv.Atoi(field)
		if err != nil || value < 0 {
			return paneScrollState{}, errors.New("无效的 tmux 滚动位置")
		}
		values[i] = value
	}
	return paneScrollState{TerminalScrollState: TerminalScrollState{Lines: values[0], Position: max(0, values[0]-values[1]), Rows: values[2]}, pane: fields[0], offset: values[1], mode: values[3] != 0}, nil
}

const paneScrollFormat = "#{pane_id}|#{history_size}|#{scroll_position}|#{pane_height}|#{pane_in_mode}"

func readPaneScrollState(conn *connection, name string, passive bool) (paneScrollState, error) {
	cmd := "tmux display-message -p -t " + quoteSh("="+name+":") + " " + quoteSh(paneScrollFormat)
	var result commandResult
	var err error
	if passive && !conn.local {
		// Legacy servers and unusual tmux names need a one-off command.
		// Passive queries never reclaim channels, even on this fallback path.
		result, err = checked(execCommandContext(context.Background(), conn.client, cmd))
		if channelRejected(err) {
			conn.scroll.mu.Lock()
			conn.scroll.pressureUntil = time.Now().Add(30 * time.Second)
			conn.scroll.mu.Unlock()
			return paneScrollState{}, errScrollPressure
		}
	} else {
		result, err = checked(execConnectionCommand(conn, cmd))
	}
	if err != nil {
		return paneScrollState{}, err
	}
	return parsePaneScrollState(result.stdout)
}

func buildScrollCommand(name string, value int, relative bool) string {
	targetExpr := strconv.Itoa(max(0, value))
	if relative {
		targetExpr = fmt.Sprintf("$((cur + (%d)))", max(-500, min(500, value)))
	}
	return scrollCommandFor(quoteSh("="+name+":"), targetExpr)
}

func scrollCommandFor(sessionTarget, targetExpr string) string {
	format := quoteSh(paneScrollFormat)
	return "s=$(tmux display-message -p -t " + sessionTarget + " " + format + ") || exit $?; " +
		"IFS='|' read -r pane lines offset rows mode <<EOF\n$s\nEOF\n" +
		"offset=${offset:-0}; cur=$((lines - offset)); [ \"$cur\" -lt 0 ] && cur=0; " +
		"target=" + targetExpr + "; " +
		"[ \"$target\" -lt 0 ] && target=0; [ \"$target\" -gt \"$lines\" ] && target=$lines; " +
		"if [ \"$target\" -eq \"$cur\" ]; then printf '%s\\n' \"$s\"; " +
		"elif [ \"$target\" -eq \"$lines\" ]; then " +
		"if [ \"$mode\" = 1 ]; then tmux send-keys -X -t \"$pane\" cancel || exit $?; fi; " +
		"tmux display-message -p -t \"$pane\" " + format + "; " +
		"else " +
		"if [ \"$mode\" != 1 ]; then tmux copy-mode -e -t \"$pane\" || exit $?; fi; " +
		"diff=$((cur - target)); " +
		"if [ \"$diff\" -gt 0 ]; then tmux send-keys -X -N \"$diff\" -t \"$pane\" scroll-up || exit $?; " +
		"else diff=$((-diff)); tmux send-keys -X -N \"$diff\" -t \"$pane\" scroll-down || exit $?; fi; " +
		"tmux display-message -p -t \"$pane\" " + format + "; fi"
}

func (c *Client) GetTerminalScrollState(id string) (TerminalScrollState, error) {
	t := c.getTerminal(id)
	if t == nil {
		return TerminalScrollState{}, errors.New("终端已关闭")
	}
	conn, err := c.current()
	if err != nil {
		return TerminalScrollState{}, err
	}
	if conn.info.Backend != "tmux" {
		return TerminalScrollState{}, errors.New("当前后端没有远端滚动历史")
	}
	if !conn.local {
		if reply, _, e := conn.scroll.request(conn.client, "get", t.name, 0); e == nil {
			state, err := parsePaneScrollState(reply)
			return state.TerminalScrollState, err
		} else if channelRejected(e) || errors.Is(e, errScrollPressure) {
			// A passive poll must not evict a background tab or try twice.
			return TerminalScrollState{}, errScrollPressure
		}
	}
	state, err := readPaneScrollState(conn, t.name, true)
	return state.TerminalScrollState, err
}

// Capture the current pane without sending keys or changing its copy mode.
// Bound both the number of physical lines and the bytes sent across SSH.
func (c *Client) TerminalSnapshot(id string, joinWrapped bool) (string, error) {
	t := c.getTerminal(id)
	if t == nil {
		return "", errors.New("终端已关闭")
	}
	conn, err := c.current()
	if err != nil {
		return "", err
	}
	if conn.info.Backend != "tmux" {
		return "", errors.New("当前会话没有 tmux 历史")
	}
	flags := "-p"
	if joinWrapped {
		flags += " -J"
	}
	cmd := "tmux capture-pane " + flags + " -S -10000 -t " + quoteSh("="+t.name+":") + " | tail -c 4194304"
	result, err := checked(execConnectionCommand(conn, cmd))
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(result.stdout) == "" {
		return "", errors.New("未能读取 tmux 历史")
	}
	if len(result.stdout) == 4194304 {
		// A truncated first line may start halfway through a character.
		if i := strings.IndexByte(result.stdout, '\n'); i >= 0 && i < len(result.stdout)-1 {
			result.stdout = result.stdout[i+1:]
		}
	}
	return strings.TrimRight(strings.ToValidUTF8(result.stdout, "�"), "\r\n"), nil
}

func (c *Client) ScrollTerminal(id string, value int, relative bool) (TerminalScrollState, error) {
	t := c.getTerminal(id)
	if t == nil {
		return TerminalScrollState{}, errors.New("终端已关闭")
	}
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	conn, err := c.current()
	if err != nil {
		return TerminalScrollState{}, err
	}
	if conn.info.Backend != "tmux" {
		return TerminalScrollState{}, errors.New("当前后端没有远端滚动历史")
	}
	var updated paneScrollState
	var reply string
	var sent bool
	if !conn.local {
		op, arg := "seek", max(0, value)
		if relative {
			op, arg = "move", max(-500, min(500, value))
		}
		reply, sent, err = conn.scroll.request(conn.client, op, t.name, arg)
	}
	switch {
	case conn.local || !sent:
		result, e := checked(execConnectionCommand(conn, buildScrollCommand(t.name, value, relative)))
		if e != nil {
			return TerminalScrollState{}, e
		}
		updated, err = parsePaneScrollState(result.stdout)
	case err != nil:
		// A lost response may mean the movement already happened. Reconcile
		// copy mode before the next keystroke, without repeating the action.
		updated, err = readPaneScrollState(conn, t.name, false)
	default:
		updated, err = parsePaneScrollState(reply)
	}
	if err != nil {
		return TerminalScrollState{}, err
	}
	if updated.mode || updated.Position < updated.Lines {
		t.scrollPane = updated.pane
	} else {
		t.scrollPane = ""
	}
	return updated.TerminalScrollState, nil
}
