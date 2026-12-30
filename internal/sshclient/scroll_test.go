package sshclient

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestParsePaneScrollState(t *testing.T) {
	state, err := parsePaneScrollState("%3|100||24|0\n")
	if err != nil || state.Position != 100 || state.Lines != 100 || state.Rows != 24 {
		t.Fatal(state, err)
	}
	state, err = parsePaneScrollState("%3|100|20|24|1\n")
	if err != nil || state.Position != 80 || !state.mode {
		t.Fatal(state, err)
	}
	for _, invalid := range []string{"", "||||", "%1|bad|0|24|0", "%1|-1|0|24|0", "%1\nmove abc 0|10|1|24|0"} {
		if _, err := parsePaneScrollState(invalid); err == nil {
			t.Fatalf("accepted %q", invalid)
		}
	}
}

func TestTmuxHistoryScrollbar(t *testing.T) {
	t.Run("single-command fallback", func(t *testing.T) { testTmuxHistory(t, false) })
	t.Run("streaming", func(t *testing.T) { testTmuxHistory(t, true) })
}

func testTmuxHistory(t *testing.T, streaming bool) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux is not installed")
	}
	socket := filepath.Join(t.TempDir(), "tmux.sock")
	tmux := func(args ...string) string {
		t.Helper()
		output, err := exec.Command("tmux", append([]string{"-S", socket}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v: %s: %v", args, output, err)
		}
		return string(output)
	}
	// Start output at column zero. Sending keys to an interactive shell can
	// race its first prompt, shifting the wrap point by the prompt width.
	tmux("-f", "/dev/null", "new-session", "-d", "-s", "work", "-x", "80", "-y", "24",
		"sh", "-c", "printf '%090d\\n' 1; seq 1 300; echo history-ready; exec cat")
	t.Cleanup(func() { _ = exec.Command("tmux", "-S", socket, "kill-server").Run() })
	// Wait for tmux to render the entire fixture before measuring history.
	deadline := time.Now().Add(3 * time.Second)
	for !strings.Contains(tmux("capture-pane", "-p", "-t", "work:"), "history-ready") {
		if time.Now().After(deadline) {
			t.Fatal("tmux did not finish rendering the test history")
		}
		time.Sleep(10 * time.Millisecond)
	}
	server := startSSH(t, nil)
	server.mu.Lock()
	if streaming {
		server.scrollStream = func(channel ssh.Channel) {
			script := strings.ReplaceAll(scrollScript(), "tmux ", "tmux -S "+quoteSh(socket)+" ")
			command := exec.Command("sh", "-c", script)
			command.Stdin, command.Stdout, command.Stderr = channel, channel, channel.Stderr()
			_ = command.Run()
		}
	}
	server.runCommand = func(cmd string) (string, error) {
		cmd = strings.ReplaceAll(cmd, "tmux ", "tmux -S "+quoteSh(socket)+" ")
		output, err := exec.Command("sh", "-c", cmd).CombinedOutput()
		return string(output), err
	}
	server.mu.Unlock()
	client := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer client.Disconnect()
	if _, err := client.Connect(inputFor(server)); err != nil {
		t.Fatal(err)
	}
	opened, err := client.OpenSession(CreateSessionInput{Name: "work"})
	if err != nil {
		t.Fatal(err)
	}
	state, err := client.GetTerminalScrollState(opened.TerminalID)
	if err != nil || state.Lines < 200 || state.Position != state.Lines {
		t.Fatal(state, err)
	}
	if streaming {
		if rows, err := client.ListSessions(); err != nil || len(rows) != 1 || rows[0].Name != "work" {
			t.Fatal("list sessions via scroll controller", rows, err)
		}
		if rows, err := client.ProbeSessions(); err != nil || len(rows) != 1 || rows[0].Name != "work" {
			t.Fatal("passive session check via scroll controller", rows, err)
		}
	}
	start := state.Lines
	state, err = client.ScrollTerminal(opened.TerminalID, -10, true)
	if err != nil || state.Position != start-10 {
		t.Fatal("wheel up", state, err)
	}
	state, err = client.ScrollTerminal(opened.TerminalID, 20, false)
	if err != nil || state.Position != 20 {
		t.Fatal("drag", state, err)
	}
	for _, join := range []bool{false, true} {
		snapshot, err := client.TerminalSnapshot(opened.TerminalID, join)
		if err != nil || !strings.Contains(snapshot, "10\n11\n12") || !strings.Contains(snapshot, "299\n300") {
			t.Fatalf("bad history snapshot, join=%v: %q, %v", join, snapshot, err)
		}
		wrapped := strings.Repeat("0", 80)
		if !join {
			wrapped += "\n"
		}
		if !strings.Contains(snapshot, wrapped+"0000000001\n") {
			t.Fatalf("unexpected line wrapping, join=%v: %q", join, snapshot)
		}
	}
	if after, err := client.GetTerminalScrollState(opened.TerminalID); err != nil || after != state {
		t.Fatal("capturing changed tmux scroll position", after, err)
	}
	state, err = client.ScrollTerminal(opened.TerminalID, 8, true)
	if err != nil || state.Position != 28 {
		t.Fatal("wheel down", state, err)
	}
	state, err = client.ScrollTerminal(opened.TerminalID, start, false)
	if err != nil || state.Position != start {
		t.Fatal("return live", state, err)
	}
	if strings.TrimSpace(tmux("display-message", "-p", "-t", "work:", "#{pane_in_mode}")) != "0" {
		t.Fatal("copy mode remains active")
	}
	if _, err := client.ScrollTerminal(opened.TerminalID, -20, true); err != nil {
		t.Fatal(err)
	}
	if err := client.WriteTerminal(opened.TerminalID, "typed"); err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(tmux("display-message", "-p", "-t", "work:", "#{pane_in_mode}")) != "0" {
		t.Fatal("typing did not leave history mode")
	}
	if _, err := client.ScrollTerminal(opened.TerminalID, -20, true); err != nil {
		t.Fatal(err)
	}
	tmux("send-keys", "-X", "-t", "work:", "cancel")
	if err := client.WriteTerminal(opened.TerminalID, "after-escape"); err != nil {
		t.Fatal(err)
	}
	if _, err := client.ScrollTerminal(opened.TerminalID, -20, true); err != nil {
		t.Fatal(err)
	}
	client.CloseTerminal(opened.TerminalID)
	if _, err := client.TerminalSnapshot(opened.TerminalID, true); err == nil {
		t.Fatal("snapshot accepted a closed terminal")
	}
	if strings.TrimSpace(tmux("display-message", "-p", "-t", "work:", "#{pane_in_mode}")) != "0" {
		t.Fatal("closing left history mode active")
	}
	if streaming {
		conn, _ := client.current()
		if conn.scroll.releaseIdle() {
			t.Fatal("last terminal left a controller running")
		}
		server.mu.Lock()
		defer server.mu.Unlock()
		count := 0
		for _, cmd := range server.commands {
			if cmd == "exec sh -c "+quoteSh(scrollScript()) {
				count++
			}
			if cmd == listCommand("tmux") || strings.HasPrefix(cmd, "s=$(tmux") || strings.HasPrefix(cmd, "tmux send-keys") {
				t.Fatal("working controller unexpectedly fell back to one-shot commands")
			}
		}
		if count != 1 {
			t.Fatalf("expected a single controller, got %d", count)
		}
	}
}
