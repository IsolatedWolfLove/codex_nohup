package sshclient

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestAIWithEightTerminals(t *testing.T) {
	server := startSSH(t, nil)
	server.mu.Lock()
	server.maxSessions = 10
	server.scrollStream = func(ch ssh.Channel) {
		io.WriteString(ch, "%1|100|0|24|0\n")
		io.Copy(io.Discard, ch)
	}
	server.aiStream = func(ch ssh.Channel) {
		io.WriteString(ch, "ready\n")
		io.Copy(io.Discard, ch)
	}
	server.mu.Unlock()
	c := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	if _, err := c.Connect(inputFor(server)); err != nil {
		t.Fatal(err)
	}
	var tabs []TerminalOpened
	for i := range 8 {
		tab, err := c.OpenSession(CreateSessionInput{Name: fmt.Sprintf("work%d", i)})
		if err != nil {
			t.Fatal(err)
		}
		tabs = append(tabs, tab)
	}
	if _, err := c.ResolveHome(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := c.GetTerminalScrollState(tabs[0].TerminalID); err != nil {
		t.Fatal(err)
	}
	// The first probe needs the idle scroll slot. The resulting listener
	// occupies it, so the next request needs the cached directory slot.
	if _, err := c.ConfigureAI("probe", "", ""); err != nil {
		t.Fatal("open integrations", err)
	}
	if _, err := c.ConfigureAI("test", "codex", "work0"); err != nil {
		t.Fatal("test notification", err)
	}
	if _, err := c.ResolveHome(t.Context()); err != nil {
		t.Fatal("reopen directory", err)
	}
	conn, _ := c.current()
	conn.browseMu.RLock()
	_, err := c.ConfigureAI("probe", "", "")
	conn.browseMu.RUnlock()
	if err == nil || conn.sftp == nil {
		t.Fatal("a directory channel in use must not be reclaimed")
	}
	if _, err := conn.sftp.RealPath("."); err != nil {
		t.Fatal("active directory channel was closed", err)
	}
	for _, tab := range tabs {
		if err := c.WriteTerminal(tab.TerminalID, "still here"); err != nil {
			t.Fatal(err)
		}
	}
}

func TestAIReportsSessionLimit(t *testing.T) {
	server := startSSH(t, nil)
	c := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	if _, err := c.Connect(inputFor(server)); err != nil {
		t.Fatal(err)
	}
	tab, err := c.OpenSession(CreateSessionInput{Name: "work"})
	if err != nil {
		t.Fatal(err)
	}
	server.mu.Lock()
	server.maxSessions = 1
	server.mu.Unlock()
	_, err = c.ConfigureAI("install", "codex", "")
	var rejected *ssh.OpenChannelError
	if !errors.As(err, &rejected) || !strings.Contains(err.Error(), "会话上限") {
		t.Fatalf("expected actionable session error, got %v", err)
	}
	if err := c.WriteTerminal(tab.TerminalID, "still here"); err != nil {
		t.Fatal(err)
	}
}

func TestAIIntegration(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux hook integration")
	}
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("requires python3")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CODEX_HOME", "")
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("STY", "123.work")
	events := make(chan TerminalEvent, 20)
	c := New(func(e TerminalEvent) {
		if e.Type != "ai-snapshot" {
			events <- e
		}
	}, nil, nil, nil, nil)
	c.conn = &connection{local: true, info: ConnectionInfo{Platform: "linux", Backend: "screen"}, done: make(chan struct{})}
	c.terminals["term"] = &terminal{id: "term", name: "123.work"}
	defer func() { c.mu.Lock(); delete(c.terminals, "term"); c.mu.Unlock(); c.Disconnect() }()
	want := func(tool, phase string) {
		t.Helper()
		select {
		case e := <-events:
			if e.Type != "ai" || e.Tool != tool || e.Phase != phase || e.TerminalID != "term" || e.Data != "" || e.Message != "" {
				t.Fatalf("wrong event: %+v", e)
			}
		case <-time.After(3 * time.Second):
			t.Fatalf("no %s %s", tool, phase)
		}
	}
	configs := map[string]string{"codex": ".codex/hooks.json", "claude": ".claude/settings.json", "agy": ".gemini/config/hooks.json"}
	for tool, path := range configs {
		path = filepath.Join(home, path)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		previous := "{\"hooks\":{\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"existing\"}]}]},\"keep\":true}"
		if err := os.WriteFile(path, []byte(previous), 0600); err != nil {
			t.Fatal(err)
		}
		for _, action := range []string{"install", "install", "test"} {
			items, err := c.ConfigureAI(action, tool, "work")
			if err != nil || len(items) != 3 {
				t.Fatalf("%s %s: %v %v", tool, action, items, err)
			}
		}
		want(tool, "test")
		if tool == "codex" {
			if _, err := exec.LookPath("tmux"); err == nil {
				sock := filepath.Join(home, "tmux.sock")
				if output, err := exec.Command("tmux", "-S", sock, "-f", "/dev/null", "new-session", "-d", "-s", "work", "sh").CombinedOutput(); err != nil {
					t.Fatal(err, string(output))
				}
				defer exec.Command("tmux", "-S", sock, "kill-server").Run()
				t.Setenv("TMUX", sock+",1,0")
				t.Setenv("TMUX_PANE", "%0")
			}
		} else {
			t.Setenv("TMUX_PANE", "")
		}
		run := func(data, phase string) {
			t.Helper()
			cmd := exec.Command("python3", "-I", filepath.Join(home, ".local/share/nohop-codex/hooks", tool+".py"), tool)
			cmd.Stdin = strings.NewReader(data)
			output, err := cmd.CombinedOutput()
			if err != nil || len(output) > 0 {
				t.Fatal(err, string(output))
			}
			want(tool, phase)
		}
		if tool == "agy" {
			run("{\"hookEventName\":\"PreInvocation\"}", "running")
			run("{\"hookEventName\":\"Stop\",\"fullyIdle\":false}", "background")
			run("{\"hookEventName\":\"Stop\",\"terminationReason\":\"USER_CANCELED\"}", "cancelled")
			run("{\"hookEventName\":\"Stop\",\"terminationReason\":\"ERROR\",\"error\":\"secret\"}", "failed")
		} else {
			run("{\"hook_event_name\":\"UserPromptSubmit\",\"prompt\":\"secret\"}", "running")
			if tool == "claude" {
				run("{\"hook_event_name\":\"PermissionRequest\"}", "waiting")
			}
			run("{\"hook_event_name\":\"Stop\"}", "done")
			if tool == "codex" {
				run(`{"hook_event_name":"Stop","termination_reason":"usage_limit_reached"}`, "failed")
				run(`{"hook_event_name":"Stop","terminationReason":"QUOTA_EXCEEDED"}`, "failed")
				run(`{"hook_event_name":"Interrupt"}`, "cancelled")
			}
			if tool == "claude" {
				run("{\"hook_event_name\":\"StopFailure\"}", "failed")
			}
		}
		if _, err := c.ConfigureAI("remove", tool, ""); err != nil {
			t.Fatal(err)
		}
		content, err := os.ReadFile(path)
		var before, after any
		if err != nil || json.Unmarshal(content, &after) != nil || json.Unmarshal([]byte(previous), &before) != nil || !reflect.DeepEqual(after, before) {
			t.Fatal(err, string(content))
		}
		if _, err = os.Stat(filepath.Join(home, ".local/share/nohop-codex/hooks", tool+".py")); !os.IsNotExist(err) {
			t.Fatal("hook not removed")
		}
	}
	if _, err := c.ConfigureAI("install", "other", ""); err == nil {
		t.Fatal("unrecognized tool")
	}
	path := filepath.Join(home, configs["codex"])
	if err := os.WriteFile(path, []byte("{bad"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := c.ConfigureAI("install", "codex", ""); err == nil {
		t.Fatal("malformed JSON accepted")
	}
	if content, _ := os.ReadFile(path); string(content) != "{bad" {
		t.Fatal("invalid config was overwritten")
	}
}

func TestAIEventsOverSSH(t *testing.T) {
	server := startSSH(t, nil)
	server.mu.Lock()
	server.aiStream = func(channel ssh.Channel) {
		io.WriteString(channel, "ready\ninvalid\n[\"other\",\"codex\",\"done\"]\n[\"work\",\"claude\",\"bogus\"]\n")
		io.WriteString(channel, "[\"work\",\"claude\",\"wait")
		io.WriteString(channel, "ing\"]\n")
		io.Copy(io.Discard, channel)
	}
	server.mu.Unlock()
	ch := make(chan TerminalEvent, 16)
	client := New(func(e TerminalEvent) { ch <- e }, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer client.Disconnect()
	if _, err := client.Connect(inputFor(server)); err != nil {
		t.Fatal(err)
	}
	tab, err := client.OpenSession(CreateSessionInput{Name: "work"})
	if err != nil {
		t.Fatal(err)
	}
	conn, _ := client.current()
	conn.aiMu.Lock()
	err = client.startAIListener(conn, "claude")
	conn.aiMu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	select {
	case e := <-ch:
		if e.Type != "ai" || e.Tool != "claude" || e.TerminalID != tab.TerminalID || e.Phase != "waiting" {
			t.Fatal(e)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("event never arrived")
	}
}

func TestCodexSharedServer(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux hook integration")
	}
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("requires python3")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	for _, name := range []string{"TMUX_PANE", "TMUX", "STY", "CODEX_HOME", "CLAUDE_CONFIG_DIR"} {
		t.Setenv(name, "")
	}
	t.Setenv("PATH", home+":"+os.Getenv("PATH"))
	write := func(path, content string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0700); err != nil {
			t.Fatal(err)
		}
	}
	read := func(path string) string {
		t.Helper()
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	write(filepath.Join(home, "tmux"), `#!/bin/sh
[ "$1" = list-panes ] || exit 1
if [ -f "$HOME/empty-once" ]; then
    mv "$HOME/empty-once" "$HOME/observed-empty"
    exit 0
fi
cat "$HOME/panes"
`)
	ch := make(chan TerminalEvent, 32)
	c := New(func(e TerminalEvent) {
		if e.Type != "ai-snapshot" {
			ch <- e
		}
	}, nil, nil, nil, nil)
	c.conn = &connection{local: true, info: ConnectionInfo{Platform: "linux", Backend: "tmux"}, done: make(chan struct{})}
	for _, name := range []string{"one", "two", "other", "shell"} {
		c.terminals[name] = &terminal{id: name, name: name}
	}
	defer func() {
		c.mu.Lock()
		clear(c.terminals)
		c.mu.Unlock()
		c.Disconnect()
	}()
	configure := func(action, token string) string {
		t.Helper()
		items, err := c.ConfigureAI(action, "codex", token)
		if err != nil || len(items) != 3 || !items[0].Enabled || items[0].UpdateAvailable {
			t.Fatalf("unexpected %s result %v: %v", action, items, err)
		}
		return items[0].RepairToken
	}
	configure("install", "")
	script := filepath.Join(home, ".local/share/nohop-codex/hooks/codex.py")
	config := filepath.Join(home, ".codex/hooks.json")
	toml := filepath.Join(home, ".codex/config.toml")
	const title = "[tui]\nterminal_title = [\"project\"]\n"
	const old = "# Nohop Codex notification hook v1\n# Shared Codex routing v2\n"
	original := read(config) + "\n"
	write(config, original)
	write(toml, title)
	write(script, old)
	token := configure("probe", "")
	if read(script) != old {
		t.Fatal("probe changed the installed hook")
	}
	configure("repair", token)
	configure("install", "")
	backups, _ := filepath.Glob(script + ".nohop-*.bak")
	if len(backups) != 1 || read(backups[0]) != old || read(script) != aiHook || read(config) != original || read(toml) != title {
		t.Fatal("script upgrade must back up once and preserve both Codex configs")
	}

	// Only the title animation differs between two Codex panes in the same directory.
	panes := func(first, second string) {
		t.Helper()
		// The observer runs concurrently. Publish each simulated tmux
		// snapshot atomically so it can't accidentally read a truncated file.
		tmp := filepath.Join(home, "next-panes")
		write(tmp,
			"%0\tone\tcodex\t/work tree\t"+first+"\n%1\ttwo\tcodex\t/work tree\t"+second+
				"\n%2\tother\tcodex\t/other\t⠧ other\n%3\tshell\tbash\t/work tree\t⠋ secret\n%4\ttwo\tcodex\t/work tree\tidle\n")
		if err := os.Rename(tmp, filepath.Join(home, "panes")); err != nil {
			t.Fatal(err)
		}
	}
	run := func(thread, event, phase string, want ...string) {
		t.Helper()
		cmd := exec.Command("python3", "-I", script, "codex")
		cmd.Stdin = strings.NewReader(fmt.Sprintf(`{"session_id":%q,"hook_event_name":%q,"cwd":"/work tree","prompt":"secret"}`, thread, event))
		if output, err := cmd.CombinedOutput(); err != nil || len(output) > 0 {
			t.Fatal(err, string(output))
		}
		if len(want) == 0 {
			select {
			case e := <-ch:
				t.Fatalf("unexpected notification for %s: %+v", event, e)
			case <-time.After(150 * time.Millisecond):
			}
		}
		missing := map[string]bool{}
		for _, name := range want {
			missing[name] = true
		}
		for range want {
			select {
			case e := <-ch:
				if e.Type != "ai" || e.Tool != "codex" || e.Phase != phase || !missing[e.TerminalID] || e.Data != "" || e.Message != "" {
					t.Fatalf("unexpected event for %s: %+v", event, e)
				}
				delete(missing, e.TerminalID)
			case <-time.After(3 * time.Second):
				t.Fatalf("missing %s for %v", event, missing)
			}
		}
	}
	panes("⠋ work", "work")
	run("a", "UserPromptSubmit", "running", "one")
	panes("⠼ work", "⠧ work")
	run("b", "UserPromptSubmit", "running", "two")
	// Automatic permission review is not a user-facing prompt.
	run("a", "PermissionRequest", "")
	panes("[ ! ] Action Required | work", "⠧ work")
	run("a", "PermissionRequest", "waiting", "one")
	run("a", "PermissionRequest", "")
	panes("work", "⠧ work")
	run("a", "PostToolUse", "running", "one")
	run("a", "Stop", "done", "one")
	run("b", "Stop", "done", "two")
	// No spinner, no binding. Include every tied session, once per session.
	panes("work", "work")
	run("a", "UserPromptSubmit", "running", "one", "two")
	run("a", "PermissionRequest", "")
	run("a", "Stop", "done", "one", "two")
	panes("work", "⠏ work")
	run("a", "Stop", "done", "two")
	// Questions do not fire PermissionRequest. The observer should recognize
	// the exact pane even with the same cwd and no spinner on either side.
	panes("work", "work")
	run("c", "UserPromptSubmit", "running", "one", "two")
	// A transient empty poll between submit and the question must not
	// terminate the only observer. There is no next hook to restart it.
	write(filepath.Join(home, "empty-once"), "")
	panes("work", "[ ! ] Action Required | work")
	select {
	case e := <-ch:
		if e.Phase != "waiting" || e.TerminalID != "two" {
			t.Fatalf("misrouted question: %+v", e)
		}
		if _, err := os.Stat(filepath.Join(home, "observed-empty")); err != nil {
			t.Fatal("observer did not exercise the empty poll", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("question without a permission request was missed")
	}
	run("c", "Stop", "done", "one", "two")
	panes("⠋ work", "work")
	run("d", "UserPromptSubmit", "running", "one")
	time.Sleep(750 * time.Millisecond)
	panes("⠋ work", "⠼ work")
	run("e", "UserPromptSubmit", "running", "two")
	time.Sleep(750 * time.Millisecond)
	// One pane loses its spinner without a Stop hook. The other remains
	// active and must keep its binding until the actual completion.
	panes("work", "⠋ work")
	select {
	case e := <-ch:
		if e.Phase != "idle" || e.TerminalID != "one" {
			t.Fatalf("interrupted turn was misrouted: %+v", e)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("missing silent reset after a dropped Stop hook")
	}
	run("e", "Stop", "done", "two")
}

func TestCodexIdleFromPreviousTurn(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux hooks")
	}
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 required")
	}
	// Replay the observer and listener together without relying on the timing
	// of tmux, Python startup or the CI scheduler.
	listener, _, _ := strings.Cut(aiListener, "\nos.chdir(")
	hook, _, _ := strings.Cut(aiHook, "\nif __name__")
	cmd := exec.Command("python3", "-I", "-c", listener+"\n"+hook+`
from unittest.mock import MagicMock

__file__ = sys.executable
now = 0
time.monotonic = lambda: now
glob.glob = lambda _: ["watch-v2-live-t-test.sock"] if now <= 2 else []
socket.socket = MagicMock()
socket.socket.return_value.__enter__.return_value.sendto.side_effect = lambda data, path: dispatch(data)

def turn(token, phase, busy=False):
    panes = [["%0", "one", True, busy], ["%1", "two", True, False]]
    dispatch(json.dumps([token, phase, phase == "running", panes]))

def codex_panes():
    if now == 1:
        return []  # transient empty poll
    return [("%0", "one", "/", now == 0, False), ("%1", "two", "/", False, now >= 1.5)]

def advance(seconds):
    global now
    if now == 0:
        # A new, ambiguous submit follows the old spinner. Its question
        # becomes confirmed on the same poll as the old turn's idle event.
        now = 0.1
        turn("old", "done")
        now = 0.45
        turn("new", "running")
        now = 0.5
    else:
        now += seconds

time.sleep = advance
turn("old", "running", True)
watch_prompts()
assert waiting == {"two"} and set(running) == {"one"}, (waiting, running)
assert set(bindings["new"].values()) == {"one", "two"}, bindings
turn("new", "done")
assert not running and not waiting

# A delayed keepalive cannot renew a newer turn. An in-order one must
# still allow that same spinner's idle notification after a dropped Stop.
now = 3
dispatch('["one", "codex", "running"]')
now = 4
dispatch('["one", "codex", "keepalive", 0.2]')
assert running["one"] == 3
dispatch('["one", "codex", "keepalive", 3.9]')
assert running["one"] == 3.9
now = 6
dispatch('["one", "codex", "idle", 3.9]')
assert not running

# The spinner that resumed a question may also be the last one seen.
dispatch('["two", "codex", "waiting"]')
now = 7.1
send(["watch-v2-live-t-test.sock"], ["two"], "codex", "resumed", observed={"two": 7})
assert running == {"two": 7}
now = 9
dispatch('["two", "codex", "idle", 7]')
assert not running and not waiting
`)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("previous turn interfered with the current question: %v\n%s", err, out)
	}
}

func TestCodexStatusTimeout(t *testing.T) {
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 required")
	}
	// Exercise the embedded listener with a fake clock, without a ten-minute
	// sleep or a connection to the user's Codex installation.
	listener, _, _ := strings.Cut(aiListener, "\nos.chdir(")
	cmd := exec.Command("python3", "-I", "-c", listener+`
now = 0
time.monotonic = lambda: now
assert next_timeout() is None
dispatch('["a", "codex", "running"]')
dispatch('["b", "codex", "running"]')
now = 590
dispatch('["b", "codex", "keepalive"]')
assert next_timeout() == 10
now = 600
assert next_timeout() == 590
dispatch('["b", "codex", "waiting"]')
assert next_timeout() is None
dispatch('["b", "codex", "idle"]')
dispatch('["b", "codex", "resumed"]')
dispatch('["b", "codex", "failed"]')
dispatch('["b", "codex", "resumed"]')
dispatch('["b", "codex", "idle"]')
assert next_timeout() is None
`)
	got, err := cmd.CombinedOutput()
	const want = `["a", "codex", "running"]
["b", "codex", "running"]
["a", "codex", "idle"]
["b", "codex", "waiting"]
["b", "codex", "running"]
["b", "codex", "failed"]
`
	if err != nil || strings.ReplaceAll(string(got), "\r\n", "\n") != want {
		t.Fatalf("unexpected timeout/keepalive sequence: %v\n%s", err, got)
	}
}

func TestHookSync(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux hooks")
	}
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 required")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CODEX_HOME", "")
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	dir := filepath.Join(home, ".local/share/nohop-codex/hooks")
	const legacy = "# Nohop Codex notification hook v1\n# previous release\n"
	// Substitute a small fixture for the historical release, without
	// embedding an entire duplicate hook or requiring git in packaged tests.
	config := strings.Replace(aiConfig, "02d32a3a27d7afbc1275743fe1225055a434fae51cd90befbf409d1fea356993", fmt.Sprintf("%x", sha256.Sum256([]byte(legacy))), 1)
	run := func(action, tool string) []AIIntegration {
		t.Helper()
		cmd := exec.Command("python3", "-I", "-c", config, action, tool, base64.StdEncoding.EncodeToString([]byte(aiHook)))
		out, err := cmd.CombinedOutput()
		var items []AIIntegration
		if err != nil || json.Unmarshal(out, &items) != nil || len(items) != 3 {
			t.Fatalf("%s: %v %s", action, err, out)
		}
		return items
	}
	read := func(path string) string {
		t.Helper()
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	write := func(path, content string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	run("install", "codex")
	run("install", "claude")
	configPath := filepath.Join(home, ".codex/hooks.json")
	before := read(configPath) + "\n"
	write(configPath, before)
	codex, claude, agy := filepath.Join(dir, "codex.py"), filepath.Join(dir, "claude.py"), filepath.Join(dir, "agy.py")
	write(codex, strings.ReplaceAll(legacy, "\n", "\r\n"))
	write(claude, legacy+"# user changes\n")
	write(agy, legacy)
	if !run("probe", "")[0].UpdateAvailable || read(codex) == aiHook {
		t.Fatal("probe should only detect the old script")
	}
	for range 2 {
		items := run("sync", "")
		if items[0].UpdateAvailable || items[0].UpdateError != "" || read(codex) != aiHook {
			t.Fatal("expected current hook, check the latest release digest", items)
		}
		if read(configPath) != before || read(claude) != legacy+"# user changes\n" || read(agy) != legacy {
			t.Fatal("sync changed user settings, a customized hook, or a disabled integration")
		}
	}
	backups, _ := filepath.Glob(codex + ".nohop-*.bak")
	if len(backups) != 1 || read(backups[0]) != strings.ReplaceAll(legacy, "\n", "\r\n") {
		t.Fatal("expected exactly one byte-for-byte backup")
	}
	write(codex, legacy+"# future or modified version\n")
	run("sync", "")
	if read(codex) != legacy+"# future or modified version\n" {
		t.Fatal("downgraded unknown hook")
	}
	if err := os.Remove(claude); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(agy, claude); err != nil {
		t.Fatal(err)
	}
	run("sync", "")
	if read(agy) != legacy || read(claude) != legacy {
		t.Fatal("followed a symlink")
	}
}

func TestCodexReconnectSnapshot(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux hooks")
	}
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 required")
	}
	home := t.TempDir()
	if err := os.WriteFile(filepath.Join(home, "codex.py"), []byte(aiHook), 0600); err != nil {
		t.Fatal(err)
	}
	listener, _, _ := strings.Cut(aiListener, "\nos.chdir(")
	cmd := exec.Command("python3", "-I", "-c", listener+`
from unittest.mock import patch
with open("codex.py", "rb") as script:
    expected = hashlib.sha256(script.read().replace(b"\r\n", b"\n")).hexdigest()
rows = "%0\tllmtry\tcodex\t/project\t⠋ work\n%1\tidle\tcodex\t/project\tidle\n"
with patch("subprocess.check_output", return_value=rows.encode()) as probe, patch("subprocess.Popen") as observer:
    recover_turns(expected, initial=True)
    observer.assert_called_once()
    assert set(recovering) == {"llmtry"}
    probe.return_value = rows.replace("⠋", "⠸").encode()
    recover_turns(expected)
    recover_turns(expected)  # tab attached after the first snapshot
    assert running["llmtry"] == recovering["llmtry"]
    dispatch('["llmtry", "codex", "done"]')
    recover_turns(expected)  # stale spinner cannot undo Stop
    assert not running
`)
	cmd.Dir = home
	const want = `["llmtry", "codex", "running"]
["llmtry", "codex", "running"]
["llmtry", "codex", "done"]
`
	if out, err := cmd.CombinedOutput(); err != nil || string(out) != want {
		t.Fatalf("unexpected reconnect sequence: %v\n%s", err, out)
	}
}
