package sshclient

import (
	"encoding/json"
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
	c := New(func(e TerminalEvent) { events <- e }, nil, nil, nil, nil)
	c.conn = &connection{local: true, info: ConnectionInfo{Platform: "linux", Backend: "screen"}, done: make(chan struct{})}
	c.terminals["term"] = &terminal{id: "term", name: "work"}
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
			run("{\"hook_event_name\":\"PermissionRequest\"}", "waiting")
			run("{\"hook_event_name\":\"Stop\"}", "done")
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
	err = client.startAIListener(conn)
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
