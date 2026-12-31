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

func TestCodexManagedDaemonInheritedPane(t *testing.T) {
	root := aiHome(t)
	installHook(t, "codex")
	home := os.Getenv("HOME")
	t.Setenv("PATH", home+":"+os.Getenv("PATH"))
	t.Setenv("TMUX_PANE", "%27")
	// The daemon's original pane still exists, so display-message succeeds
	// even when a hook belongs to a different terminal entirely.
	tmux := `#!/bin/sh
if [ "$1" = display-message ]; then echo vps; exit; fi
case "$*" in
  *session_activity*) sed "s/RECENT/$(date +%s)/g" "$HOME/panes" ;;
  *) cut -f1-3,5- "$HOME/panes" ;;
esac
`
	if err := os.WriteFile(filepath.Join(home, "tmux"), []byte(tmux), 0700); err != nil {
		t.Fatal(err)
	}
	panes := func(download, vps string) {
		t.Helper()
		data := "%25\tgit\tcodex\t0\t/repo\t⠋ secret\n" +
			"%27\tvps\tcodex\t0\t/shared\t" + vps + "\n" +
			"%28\tdownload\tcodex\tRECENT\t/shared\t" + download + "\n" +
			"%33\tnet\tcodex\t0\t/net\t⠧ busy\n"
		if err := os.WriteFile(filepath.Join(home, "panes"), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	run := func(thread, cwd, event string) {
		t.Helper()
		// Use an actual parent process with the Codex 0.180 daemon flags.
		parent := `import subprocess,sys; sys.exit(subprocess.call([sys.executable, "-I", sys.argv[1], "codex"]))`
		cmd := exec.Command("python3", "-I", "-c", parent, filepath.Join(root, "codex.py"), "app-server", "--listen", "unix://", "--managed-daemon")
		cmd.Stdin = strings.NewReader(fmt.Sprintf(`{"session_id":%q,"cwd":%q,"hook_event_name":%q}`, thread, cwd, event))
		if out, err := cmd.CombinedOutput(); err != nil || len(out) != 0 {
			t.Fatal(err, string(out))
		}
	}
	panes("idle", "⠙ busy")
	run("private-1", "/repo", "UserPromptSubmit")
	run("private-2", "/shared", "UserPromptSubmit") // before download starts animating
	panes("⠙ busy", "⠋ busy")
	run("private-3", "/shared", "PostToolUse")
	run("unrelated", "/outside-tmux", "Stop")
	panes("idle", "⠸ busy")
	run("private-2", "/shared", "Stop")
	run("private-1", "/repo", "Interrupt")
	run("unknown", "/shared", "Stop") // neither an identified turn nor a unique pane
	data, err := os.ReadFile(filepath.Join(root, "status-codex.json"))
	if err != nil || strings.Contains(string(data), "private") || strings.Contains(string(data), "secret") || strings.Contains(string(data), "/shared") {
		t.Fatal("invalid managed daemon state", err)
	}
	var state struct {
		Active  map[string]AIStatus
		Results []AIStatus
	}
	if err := json.Unmarshal(data, &state); err != nil || len(state.Active) != 1 || state.Active["vps"].Phase != "running" || len(state.Results) != 2 ||
		state.Results[0].SessionName != "download" || state.Results[0].Phase != "done" || state.Results[0].Start == 0 ||
		state.Results[1].SessionName != "git" || state.Results[1].Phase != "cancelled" || state.Results[1].Start == 0 {
		t.Fatalf("a shared daemon routed a turn to its launcher: %+v (%v)", state, err)
	}
	// A CLI running directly in its own pane still has an authoritative ID.
	runHook(t, root, "codex", `{"session_id":"direct","cwd":"/repo","hook_event_name":"Stop"}`)
	data, err = os.ReadFile(filepath.Join(root, "status-codex.json"))
	if err != nil || json.Unmarshal(data, &state) != nil || len(state.Results) != 3 || state.Results[2].SessionName != "vps" {
		t.Fatal("direct tmux hook lost its pane", err)
	}
	panes("idle", "idle")
	run("private-4", "/net", "PostToolUse")
	run("", "/shared", "UserPromptSubmit") // missing thread must not trust %27 either
	data, err = os.ReadFile(filepath.Join(root, "status-codex.json"))
	state.Active = nil
	if err != nil || json.Unmarshal(data, &state) != nil || len(state.Active) != 1 || state.Active["net"].Phase != "running" {
		t.Fatalf("net refreshed an idle launcher: %+v (%v)", state, err)
	}
}

func TestCodexDaemonUpgrade(t *testing.T) {
	root := aiHome(t)
	installHook(t, "codex")
	listener, _, _ := strings.Cut(aiListener, "\nos.chdir(")
	cmd := exec.Command("python3", "-I", "-c", listener+`
from unittest.mock import patch
expected = releases[-1]
hook = verified_hook("codex", expected)
watched.add("codex")
panes = [["%27", "vps", True, False], ["%28", "download", True, True]]
choose = hook["shared_sessions"]
assert not choose({}, "new", True, panes, set())  # old spinner predates this submit
other = {"download": {"thread": "old", "sample": time.monotonic()}}
assert not choose(other, "new", False, panes, set())  # only the idle launcher is unbound
assert choose(other, "new", True, panes, {"%27"}) == {"vps"}
assert not choose(other, "new", False, panes, set(), True)
hook["remember"]("codex", "running", {"vps", "direct"})
hook["remember"]("codex", "running", set(), True, ("bound", True, [["%28", "download", True, True]], set()))
active, results = hook["read_state"]("codex")
assert active["download"]["thread"] == "bound"
del active["vps"]["direct"]  # beta.4 trusted a stale inherited pane
hook["write_state"]("codex", active, results)
rows = "%27\tvps\tcodex\t/shared\tidle\n%33\tnet\tcodex\t/net\t⠋ work\n%42\tdirect\tcodex\t/x\tcustom\n%28\tdownload\tcodex\t/shared\tidle\n"
with patch("subprocess.check_output", return_value=rows.encode()) as probe, patch("subprocess.Popen"):
    snap = initial_snapshot(expected, True)
    assert [r["sessionName"] for r in snap["snapshot"]] == ["direct"], snap
    assert "direct" not in snap["snapshot"][0]
    assert set(recovering) == {"net"}, recovering
    recover_turns(expected)
    assert set(running) == {"direct"}, running  # static spinner, no live event
    probe.return_value = rows.replace("⠋", "⠹").encode()
    recover_turns(expected)
    assert set(running) == {"net", "direct"}, running
`)
	cmd.Dir = root
	if out, err := cmd.CombinedOutput(); err != nil || strings.TrimSpace(string(out)) != `["net", "codex", "running"]` {
		t.Fatalf("stale launcher survived upgrade: %v\n%s", err, out)
	}
}

func TestCodexDiscoveryAfterIdle(t *testing.T) {
	root := aiHome(t)
	installHook(t, "codex")
	listener, _, _ := strings.Cut(aiListener, "\nos.chdir(")
	cmd := exec.Command("python3", "-I", "-c", listener+`
from unittest.mock import MagicMock
hook = verified_hook("codex", releases[-1])
now = 0
time.monotonic = lambda: now
new = "watch-v2-live-t-state-panes-test.sock"
old = "watch-v2-live-t-state-older.sock"
hook["glob"].glob = lambda _: [old, new] if now < 13 else [old]
def receive(data, path):
    event = json.loads(data)
    if path == new:
        dispatch(data)
    else:
        assert event[2] != "spinning", event
sock = MagicMock()
sock.return_value.__enter__.return_value.sendto.side_effect = receive
socket.socket = sock

def panes():
    if now < 5 or now >= 10:
        return
    frame = "⠙" if now % 1 else "⠋"
    yield "%1", "download", "/same", frame if now < 8 else "", False
    yield "%2", "git", "/repo", frame if now < 7 else "", False
    yield "%3", "vps", "/same", "⠋", False  # static for every sample
    yield "%4", "prompt", "/same", frame, False
    yield "%5", "prompt", "/same", "", True
    if now == 5:
        yield "%6", "switched", "/same", "⠋", False
    elif now == 5.5:
        yield "%7", "switched", "/same", "⠙", False
hook["codex_panes"] = panes
def advance(seconds):
    global now
    now += seconds
    assert now < 17, "idle observer stayed alive with only a legacy listener"
    if now == 6:
        assert set(running) == {"download", "git"} and waiting == {"prompt"}, (running, waiting)
        status("git", "codex", "done")
        dispatch('["git", "codex", "spinning", 5.9]')
        assert "git" not in running
    if now == 10:
        assert not running and waiting == {"prompt"}
        status("download", "codex", "running")
        dispatch('["download", "codex", "spinning", 7]')
        assert running["download"] == 10
        status("download", "codex", "cancelled")
        dispatch('["download", "codex", "spinning", 9]')
        assert not running
time.sleep = advance
hook["watch_prompts"]()
assert now >= 13 and not running
assert not Path("status-codex.json").exists()
`)
	cmd.Dir = root
	want := `["download", "codex", "running"]
["git", "codex", "running"]
["prompt", "codex", "waiting"]
["git", "codex", "done"]
["download", "codex", "idle"]
["download", "codex", "running"]
["download", "codex", "cancelled"]
`
	if out, err := cmd.CombinedOutput(); err != nil || string(out) != want {
		t.Fatalf("missing or spurious signal: %v\n%s", err, out)
	}
}

func TestCodexLastToolAfterSpinner(t *testing.T) {
	root := aiHome(t)
	installHook(t, "codex")
	listener, _, _ := strings.Cut(aiListener, "\nos.chdir(")
	cmd := exec.Command("python3", "-I", "-c", listener+`
hook = verified_hook("codex", releases[-1])
now = 12
time.monotonic = lambda: now
time.time = lambda: 1700000000 + now
def emit(submit):
    row, = hook["remember"]("codex", "running", {"net"}, submit)
    dispatch(json.dumps(row))

def stopped(last_spinner):
    hook["remember"]("codex", "idle", {"net"}, observed={"net": last_spinner})
    dispatch(json.dumps(["net", "codex", "idle", last_spinner]))
    active, results = hook["read_state"]("codex")
    assert not results and set(active) == set(running), (active, results, running)

emit(True)
now = 21.3
emit(False)  # PostToolUse lands between the final spinner and the first idle sample.
now = 23
stopped(21)
assert not running, running

now = 24
emit(True)
now = 31.3
emit(True)  # A different turn in that same short interval must survive.
now = 31.4
emit(False)
now = 33
stopped(31)
assert set(running) == {"net"}
now = 35
stopped(33)
assert not running
`)
	cmd.Dir = root
	out, err := cmd.CombinedOutput()
	if err != nil || strings.Count(string(out), `["net", "codex", "idle"]`) != 2 || strings.Contains(string(out), "since") {
		t.Fatalf("last tool event interfered with idle detection: %v\n%s", err, out)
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

func TestAIDiscoverAndRepair(t *testing.T) {
	root := aiHome(t)
	ch := make(chan TerminalEvent, 20)
	client := New(func(e TerminalEvent) { ch <- e }, nil, nil, nil, nil)
	client.conn = &connection{local: true, info: ConnectionInfo{Platform: "linux", Backend: "screen"}, done: make(chan struct{})}
	defer client.Disconnect()
	configure := func(action, token string) []AIIntegration {
		t.Helper()
		items, err := client.ConfigureAI(action, "claude", token)
		if err != nil {
			t.Fatal(action, err)
		}
		return items
	}
	read := func(path string) string {
		t.Helper()
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	if len(configure("discover", "")) != 0 {
		t.Fatal("discovered a nonexistent hook")
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatal("discovery created a directory")
	}
	installHook(t, "claude")
	t.Setenv("STY", "317.net")
	runHook(t, root, "claude", `{"hook_event_name":"UserPromptSubmit"}`)
	path := filepath.Join(root, "claude.py")
	settings := filepath.Join(os.Getenv("HOME"), ".claude/settings.json")
	state := filepath.Join(root, "status-claude.json")
	config, history := read(settings), read(state)
	write := func(text string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	checkSnapshot := func(health string) {
		t.Helper()
		select {
		case e := <-ch:
			if e.Type != "ai-snapshot" || e.Health["claude"] != health || (health == "ok" && (len(e.Snapshot) != 1 || e.Snapshot[0].Phase != "running" || e.Snapshot[0].SessionName != "net")) {
				t.Fatalf("unexpected snapshot: %+v", e.AIUpdate)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("missing snapshot", health)
		}
	}
	write(aiHook + "# custom\r\n")
	items := configure("discover", "")
	if len(items) != 1 || items[0].Tool != "claude" || items[0].Issue != "modified" || len(items[0].RepairToken) != 64 || items[0].UpdateAvailable {
		t.Fatal(items)
	}
	checkSnapshot("modified")
	const edited = "# another client changed this file\r\n"
	write(edited)
	if _, err := client.ConfigureAI("repair", "claude", items[0].RepairToken); err == nil {
		t.Fatal("stale repair token accepted")
	}
	if _, err := client.ConfigureAI("test", "claude", "net"); err == nil {
		t.Fatal("ran unrecognized script")
	}
	observed := configure("sync", "")[1]
	if read(path) != edited {
		t.Fatal("sync modified an unknown script")
	}
	fixed := configure("repair", observed.RepairToken)[1]
	if fixed.Issue != "" || fixed.BackupName == "" || read(filepath.Join(root, fixed.BackupName)) != edited || read(path) != aiHook {
		t.Fatal("repair failed", fixed)
	}
	checkSnapshot("ok")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	missing := configure("probe", "")[1]
	if missing.RepairToken != "missing" {
		t.Fatal(missing)
	}
	if err := os.Symlink(settings, path); err != nil {
		t.Fatal(err)
	}
	if _, err := client.ConfigureAI("repair", "claude", missing.RepairToken); err == nil || configure("probe", "")[1].RepairToken != "" {
		t.Fatal("accepted a symbolic link")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	fixed = configure("repair", missing.RepairToken)[1]
	if fixed.Issue != "" || fixed.BackupName != "" || read(path) != aiHook || read(settings) != config || read(state) != history {
		t.Fatal("missing script or changed settings/history", fixed)
	}
	checkSnapshot("ok")
}
