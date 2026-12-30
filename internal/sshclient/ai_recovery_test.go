package sshclient

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func aiHome(t *testing.T) string {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("Linux AI hooks")
	}
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("requires python3")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	for _, key := range []string{"TMUX", "TMUX_PANE", "STY", "CODEX_HOME", "CLAUDE_CONFIG_DIR"} {
		t.Setenv(key, "")
	}
	return filepath.Join(home, ".local/share/nohop-codex/hooks")
}

func installHook(t *testing.T, tool string) {
	t.Helper()
	cmd := exec.Command("python3", "-I", "-c", aiConfig, "install", tool, base64.StdEncoding.EncodeToString([]byte(aiHook)))
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
}

func runHook(t *testing.T, root, tool, event string) {
	t.Helper()
	cmd := exec.Command("python3", "-I", filepath.Join(root, tool+".py"), tool)
	cmd.Stdin = strings.NewReader(event)
	if out, err := cmd.CombinedOutput(); err != nil || len(out) > 0 {
		t.Fatalf("hook must exit silently: %v %s", err, out)
	}
}

func aiDevice(t *testing.T, backend string) (*Client, func() TerminalEvent) {
	t.Helper()
	events := make(chan TerminalEvent, 16)
	client := New(func(e TerminalEvent) { events <- e }, nil, nil, nil, nil)
	client.conn = &connection{local: true, info: ConnectionInfo{Platform: "linux", Backend: backend, InstanceID: "test-login"}, done: make(chan struct{})}
	t.Cleanup(client.Disconnect)
	if _, err := client.ConfigureAI("probe", "", ""); err != nil {
		t.Fatal(err)
	}
	return client, func() TerminalEvent {
		t.Helper()
		select {
		case e := <-events:
			return e
		case <-time.After(3 * time.Second):
			t.Fatal("no event from AI channel")
		}
		return TerminalEvent{}
	}
}

func TestAIOfflineRecovery(t *testing.T) {
	root := aiHome(t)
	installHook(t, "codex")
	installHook(t, "claude")
	t.Setenv("STY", "241.训练")
	for _, event := range []string{"UserPromptSubmit", "Stop", "UserPromptSubmit", "StopFailure", "Interrupt", "UserPromptSubmit", "PermissionRequest"} {
		runHook(t, root, "claude", fmt.Sprintf(`{"hook_event_name":%q,"prompt":"sensitive","session_id":"sensitive","command":"sensitive"}`, event))
	}
	// No socket or open PTY anywhere on this machine while the hooks run.
	path := filepath.Join(root, "status-claude.json")
	data, err := os.ReadFile(path)
	if err != nil || strings.Contains(string(data), "sensitive") {
		t.Fatal("missing or non-private state", err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("state must be private", err)
	}
	first, next := aiDevice(t, "screen")
	e := next()
	if e.Type != "ai-snapshot" || e.InstanceID != "test-login" || len(e.Snapshot) != 4 || e.Health["claude"] != "ok" || e.Health["codex"] != "ok" {
		t.Fatalf("unexpected snapshot: %+v", e.AIUpdate)
	}
	seen := map[string]bool{}
	for i, phase := range []string{"done", "failed", "cancelled", "waiting"} {
		row := e.Snapshot[i]
		if row.Phase != phase || row.Tool != "claude" || row.SessionName != "训练" || !validAIStatus(row) || seen[row.EventID] {
			t.Fatalf("unexpected offline outcome %+v", row)
		}
		seen[row.EventID] = true
	}
	if e.Snapshot[0].Start == 0 || e.Snapshot[0].At < e.Snapshot[0].Start {
		t.Fatal("lost original turn time")
	}
	_, another := aiDevice(t, "screen")
	copy := another()
	if len(copy.Snapshot) != 4 || copy.Snapshot[0] != e.Snapshot[0] {
		t.Fatal("first client consumed the second client's history")
	}
	runHook(t, root, "claude", `{"hook_event_name":"Stop"}`)
	a, b := next(), another()
	if a.Type != "ai" || a.EventID == "" || a.EventID != b.EventID || a.At != b.At || a.SessionName != "训练" || a.TerminalID != "" || a.Phase != "done" {
		t.Fatal("live status must route before PTY attach", a, b)
	}
	_, reopened := aiDevice(t, "screen")
	last := reopened()
	if len(last.Snapshot) != 4 || last.Snapshot[3].EventID != a.EventID {
		t.Fatal("live event and replay must have identical IDs")
	}
	if _, err = first.ConfigureAI("remove", "claude", ""); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("uninstall left the tool's state behind")
	}
}

func TestAICodexOfflineBinding(t *testing.T) {
	root := aiHome(t)
	installHook(t, "codex")
	home := os.Getenv("HOME")
	t.Setenv("PATH", home+":"+os.Getenv("PATH"))
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(home, name), []byte(text), 0700); err != nil {
			t.Fatal(err)
		}
	}
	write("tmux", "#!/bin/sh\ncat \"$HOME/panes\"\n")
	panes := func(one, two string) {
		write("panes", "%1\tone\tcodex\t/private-dir\t"+one+"\n%2\ttwo\tcodex\t/private-dir\t"+two+"\n")
	}
	run := func(thread, event string) {
		runHook(t, root, "codex", fmt.Sprintf(`{"session_id":%q,"hook_event_name":%q,"cwd":"/private-dir","prompt":"sensitive"}`, thread, event))
	}
	panes("⠋ secret-title", "idle")
	run("private-thread-one", "UserPromptSubmit")
	panes("⠋ secret-title", "⠋ work")
	run("private-thread-two", "UserPromptSubmit")
	panes("idle", "⠋ work")
	run("private-thread-one", "Stop")
	raw, err := os.ReadFile(filepath.Join(root, "status-codex.json"))
	if err != nil || strings.Contains(string(raw), "private") || strings.Contains(string(raw), "secret") || strings.Contains(string(raw), "sensitive") {
		t.Fatal("hook stored CLI content", err)
	}
	_, next := aiDevice(t, "tmux")
	e := next()
	wire, _ := json.Marshal(e)
	if len(e.Snapshot) != 2 || e.Snapshot[0].Phase != "running" || e.Snapshot[0].SessionName != "two" || e.Snapshot[1].SessionName != "one" || e.Snapshot[1].Phase != "done" || strings.Contains(string(wire), "thread") || strings.Contains(string(wire), "sample") {
		t.Fatalf("misrouted offline state: %s", wire)
	}
	run("private-thread-two", "Interrupt")
	if e := next(); e.Phase != "cancelled" || e.SessionName != "two" {
		t.Fatal("lost interruption", e)
	}
}

func TestAIHookBoundsAndHealth(t *testing.T) {
	root := aiHome(t)
	installHook(t, "claude")
	// Verify the same code called on each heartbeat, without a 25s sleep.
	listener, _, _ := strings.Cut(aiListener, "\nos.chdir(")
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(aiHook)))
	cmd := exec.Command("python3", "-I", "-c", listener+`
from unittest.mock import patch
expected = sys.argv[1]
watched.add("claude")
hook = verified_hook("claude", expected)
assert check_health() == {"claude": "ok"}
settings = configs["claude"].read_text()
edited = json.loads(settings)
edited["hooks"]["Stop"][0]["matcher"] = "never"
configs["claude"].write_text(json.dumps(edited))
assert check_health() == {"claude": "rules"}
configs["claude"].write_text(settings)
for i in range(105):
    hook["remember"]("claude", "done", {str(i)})
for i in range(132):
    hook["remember"]("claude", "running", {str(i)})
active, results = hook["read_state"]("claude")
assert len(active) == 128 and len(results) == 100 and results[0]["sessionName"] == "5"
with patch("time.time", return_value=time.time()+3601):
    assert len(initial_snapshot(expected, False)["snapshot"]) == 100
with patch("time.time", return_value=time.time()+8*86400):
    assert initial_snapshot(expected, False)["snapshot"] == []
hook["health"]("claude", "runtime")
assert check_health() == {"claude": "runtime"}
hook["health"]("claude")
assert check_health() == {"claude": "ok"}
Path("status-claude.json").write_text("{invalid")
assert initial_snapshot(expected, False)["health"] == {"claude": "storage"}
script = Path("claude.py")
script.write_text("raise AssertionError('do not execute a custom hook')")
assert check_health() == {"claude": "modified"}
assert verified_hook("claude", expected) is None
script.unlink()
assert check_health() == {"claude": "missing"}
configs["claude"].write_text("{}")
assert check_health() == {"claude": "rules"}
configs["claude"].write_text("{bad")
assert check_health() == {"claude": "config"}
`, digest)
	cmd.Dir = root
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("health checks and retention: %v %s", err, out)
	}
}

func TestAIHeartbeatDeadline(t *testing.T) {
	stopped := make(chan bool, 1)
	tick := make(chan struct{}, 1)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go watchAIListener(ctx, nil, tick, 50*time.Millisecond, func(hung bool) { stopped <- hung })
	select {
	case hung := <-stopped:
		if !hung {
			t.Fatal("timeout treated as a clean shutdown")
		}
	case <-time.After(time.Second):
		t.Fatal("stalled listener was not stopped")
	}
	go watchAIListener(ctx, nil, tick, time.Second, func(hung bool) { stopped <- hung })
	tick <- struct{}{}
	cancel()
	if <-stopped {
		t.Fatal("clean disconnect counted as heartbeat failure")
	}
}

func TestAIListenerReopensAfterChannelExit(t *testing.T) {
	server := startSSH(t, nil)
	server.mu.Lock()
	server.aiStream = func(channel ssh.Channel) {
		// A Python process exits right after its initial heartbeat. Only
		// this channel goes away. The transport and the login stay alive.
		fmt.Fprintln(channel, "ready")
		fmt.Fprintln(channel, `{"health":{"codex":"ok"},"snapshot":[]}`)
	}
	server.mu.Unlock()
	events := make(chan TerminalEvent, 8)
	client := New(func(e TerminalEvent) {
		if strings.HasPrefix(e.Type, "ai-") {
			events <- e
		}
	}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer client.Disconnect()
	info, err := client.Connect(inputFor(server))
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := client.ConfigureAI("probe", "", ""); err != nil {
			t.Fatal(err)
		}
		for _, want := range []string{"ai-snapshot", "ai-offline"} {
			select {
			case e := <-events:
				if e.Type != want || e.AIUpdate == nil || e.InstanceID != info.InstanceID {
					t.Fatalf("expected %s for the current login, got %+v", want, e)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("missing listener event", want)
			}
		}
	}
}

func TestAISnapshotValidation(t *testing.T) {
	var events []TerminalEvent
	client := New(func(e TerminalEvent) { events = append(events, e) }, nil, nil, nil, nil)
	conn := &connection{local: true, info: ConnectionInfo{InstanceID: "login"}, done: make(chan struct{})}
	client.conn = conn
	defer client.Disconnect()
	for _, invalid := range []string{`{"health":{"codex":"raw remote message"}}`, `{"health":{"tool":"ok"}}`, `{"sessionName":"x","tool":"codex","phase":"done","eventId":"oops"}`} {
		if client.dispatchAI(conn, []byte(invalid)) {
			t.Fatal("accepted an invalid pulse")
		}
	}
	if len(events) != 0 {
		t.Fatal("unexpected status")
	}
	if !client.dispatchAI(conn, []byte(`{"health":{"codex":"ok"},"snapshot":[{"tool":"codex","sessionName":"训练","phase":"done","at":1234,"eventId":"abcdefabcdefabcdefabcdefabcdefab","prompt":"secret"},{"tool":"codex","phase":"bogus"}]}`)) {
		t.Fatal("snapshot ignored")
	}
	if len(events) != 1 || len(events[0].Snapshot) != 1 {
		t.Fatal(events)
	}
	wire, err := json.Marshal(events[0])
	if err != nil || strings.Contains(string(wire), "secret") || !strings.Contains(string(wire), `"instanceId":"login"`) || !strings.Contains(string(wire), `"type":"ai-snapshot"`) {
		t.Fatal(string(wire))
	}
}
