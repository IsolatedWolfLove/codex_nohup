package sshclient

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

func TestShellCommands(t *testing.T) {
	for _, invalid := range []string{" train/run'; reboot ", "bad'; touch /tmp/x", "train.v1", ":", "-name", "", strings.Repeat("名", 61)} {
		if cmd, err := attachCommand("tmux", invalid, ""); err == nil || cmd != "" {
			t.Fatalf("accepted invalid new name: %q", invalid)
		}
	}
	cmd, err := attachCommand("tmux", "训练_1", "/data/a'b")
	if err != nil || strings.Contains(cmd, "'; touch /tmp/x") || !strings.Contains(cmd, `-c '/data/a'\''b'`) {
		t.Fatal(cmd, err)
	}
	if parseBackend("noise\nscreen\n") != "screen" || parseBackend("") != "none" {
		t.Fatal("backend")
	}
	items, err := parseSessions("tmux", commandResult{stdout: "work|组|2|0|123\n"})
	if err != nil || len(items) != 1 || items[0].Name != "work|组" || items[0].Windows != 2 || items[0].Attached || items[0].CreatedAt != 123 {
		t.Fatal(items, err)
	}
	items, err = parseSessions("screen", commandResult{stdout: "\t123.work train\t(Attached)\n"})
	if err != nil || len(items) != 1 || items[0].Name != "123.work train" || !items[0].Attached {
		t.Fatal(items, err)
	}
	if _, err := attachCommand("none", "x", ""); err == nil {
		t.Fatal("unsupported backend accepted")
	}
	tildeCmd, err := attachCommand("tmux", "work", "~")
	if err != nil || strings.Contains(tildeCmd, " -c ") || !strings.Contains(tildeCmd, `cd "$HOME" &&`) {
		t.Fatal("tilde cwd should omit -c", tildeCmd, err)
	}
	subCmd, err := attachCommand("tmux", "work", "~/sub'dir")
	if err != nil || !strings.Contains(subCmd, `-c "$HOME/"'sub'\''dir'`) {
		t.Fatal("sub tilde cwd", subCmd, err)
	}
	for _, backend := range []string{"tmux", "screen"} {
		relative, err := sessionCommand(backend, "work", "code $(echo no)", false)
		if err != nil || !strings.Contains(relative, `cd "$HOME/"'code $(echo no)' &&`) {
			t.Fatal("unsafe relative cwd", relative, err)
		}
		attach, err := sessionCommand(backend, "work", "/stale", true)
		if err != nil || strings.Contains(attach, "/stale") || strings.Contains(attach, "new-session") || strings.Contains(attach, "RR") {
			t.Fatal("recovery may create a new session", attach, err)
		}
	}
	if got := buildAgentCmd(`C:\Users\a b\nohop-agent.exe`, true, "list"); got != `"C:\Users\a b\nohop-agent.exe" list` {
		t.Fatal("winCmd direct buildAgentCmd:", got)
	}
	if got := buildAgentCmd(`C:\Users\a\nohop-agent.exe`, false, "list"); !strings.HasPrefix(got, "powershell.exe ") {
		t.Fatal("powershell fallback buildAgentCmd:", got)
	}
}

func TestSessionListDistinguishesMissingFromUnavailable(t *testing.T) {
	for _, tc := range []struct {
		backend, output string
		code            int
		empty           bool
	}{
		{"tmux", "no server running on /tmp/tmux-1000/default\n", 1, true},
		{"tmux", "error connecting to /tmp/socket (No such file or directory)\n", 1, true},
		{"tmux", "no sessions", 1, true},
		{"screen", "No Sockets found in /run/screen/S-dev.\r\n", 1, true},
		{"tmux", "error connecting to /tmp/socket (Permission denied)", 1, false},
		{"tmux", "work|1|0|123\ntruncated|1", 0, false},
		{"tmux", "", 1, false},
		{"screen", "Directory must have mode 700", 1, false},
		{"screen", "unrecognized output", 0, false},
	} {
		items, err := parseSessions(tc.backend, commandResult{stdout: tc.output, code: tc.code})
		if (err == nil) != tc.empty || len(items) != 0 {
			t.Errorf("%s %q: got %v, %v", tc.backend, tc.output, items, err)
		}
	}
}

func TestTerminalCoalescing(t *testing.T) {
	var mu sync.Mutex
	var events []TerminalEvent
	term := &terminal{
		id:       "c",
		coalesce: 15 * time.Millisecond,
		emit: func(e TerminalEvent) {
			mu.Lock()
			events = append(events, e)
			mu.Unlock()
		},
	}
	term.markReady()
	// Idle write emits immediately without waiting for coalesce timer.
	term.Write([]byte("a"))
	mu.Lock()
	countAfterFirst := len(events)
	mu.Unlock()
	if countAfterFirst != 1 {
		t.Fatalf("expected immediate interactive emit, got %d", countAfterFirst)
	}
	// Rapid burst writes within coalesce window batch together and flush before exit.
	term.Write([]byte("b"))
	term.Write([]byte("c"))
	term.Write([]byte("d"))
	mu.Lock()
	countDuringBurst := len(events)
	mu.Unlock()
	if countDuringBurst != 1 {
		t.Fatalf("expected burst writes to coalesce, got %d events", countDuringBurst)
	}
	term.finish(nil)
	mu.Lock()
	defer mu.Unlock()
	if len(events) != 3 || events[1].Type != "data" || events[2].Type != "exit" {
		t.Fatalf("expected coalesced data then exit, got %+v", events)
	}
	raw, _ := base64.StdEncoding.DecodeString(events[1].Data)
	if string(raw) != "bcd" {
		t.Fatalf("expected coalesced payload 'bcd', got %q", raw)
	}
}
func TestTerminalReplay(t *testing.T) {
	events := []TerminalEvent{}
	term := &terminal{id: "t", emit: func(e TerminalEvent) { events = append(events, e) }}
	data := []byte("终端🙂")
	term.Write(data[:2])
	term.Write(data[2:])
	term.finish(nil)
	if len(events) != 0 {
		t.Fatal("events before ready")
	}
	term.markReady()
	term.markReady()
	if len(events) != 2 || events[1].Type != "exit" {
		t.Fatal(events)
	}
	raw, _ := base64.StdEncoding.DecodeString(events[0].Data)
	if !bytes.Equal(raw, data) {
		t.Fatal("corrupted data")
	}
}
func TestTerminalHistoryBound(t *testing.T) {
	term := &terminal{emit: func(TerminalEvent) {}}
	term.Write(bytes.Repeat([]byte{'a'}, maxHistory))
	term.Write([]byte("tail"))
	if len(term.buffer) != maxHistory || string(term.buffer[len(term.buffer)-4:]) != "tail" {
		t.Fatal("unbounded history")
	}
}
func signer(t *testing.T) ssh.Signer {
	t.Helper()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	s, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	return s
}
func TestHostKeyTrust(t *testing.T) {
	path := filepath.Join(t.TempDir(), "known_hosts")
	asked := 0
	callback := HostKeyCallback(path, func(host, fingerprint string) bool { asked++; return true })
	address := &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 2222}
	key := signer(t).PublicKey()
	for i := 0; i < 2; i++ {
		if err := callback("127.0.0.1:2222", address, key); err != nil {
			t.Fatal(err)
		}
	}
	if asked != 1 {
		t.Fatal("trusted host prompted twice")
	}
	if err := callback("127.0.0.1:2222", address, signer(t).PublicKey()); err == nil {
		t.Fatal("changed key accepted")
	}
	if asked != 1 {
		t.Fatal("changed key prompted instead of rejected")
	}
	declined := HostKeyCallback(filepath.Join(t.TempDir(), "known_hosts"), func(string, string) bool { return false })
	if err := declined("127.0.0.1:2222", address, key); err == nil {
		t.Fatal("declined key accepted")
	}
}

type fakeServer struct {
	listener       net.Listener
	mu             sync.Mutex
	rejectNext     bool
	maxSessions    int32
	commands       []string
	connections    []*ssh.ServerConn
	runCommand     func(string) (string, error)
	aiStream       func(ssh.Channel)
	resourceStream func(ssh.Channel)
	scrollStream   func(ssh.Channel)
}

func startSSH(t *testing.T, public ssh.PublicKey) *fakeServer {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeServer{listener: listener}
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, password []byte) (*ssh.Permissions, error) {
			if string(password) == "secret" {
				return nil, nil
			}
			return nil, fmt.Errorf("bad password")
		},
		PublicKeyCallback: func(c ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if public != nil && bytes.Equal(key.Marshal(), public.Marshal()) {
				return nil, nil
			}
			return nil, fmt.Errorf("bad key")
		},
	}
	cfg.AddHostKey(signer(t))
	go func() {
		for {
			raw, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				conn, channels, reqs, err := ssh.NewServerConn(raw, cfg)
				if err != nil {
					raw.Close()
					return
				}
				f.mu.Lock()
				f.connections = append(f.connections, conn)
				f.mu.Unlock()
				go ssh.DiscardRequests(reqs)
				var sessions atomic.Int32
				for incoming := range channels {
					f.mu.Lock()
					reject := f.rejectNext
					limit := f.maxSessions
					f.rejectNext = false
					f.mu.Unlock()
					if reject {
						_ = incoming.Reject(ssh.ResourceShortage, "session limit")
						continue
					}
					if limit > 0 && sessions.Load() >= limit {
						_ = incoming.Reject(ssh.ConnectionFailed, "open failed")
						continue
					}
					channel, requests, err := incoming.Accept()
					if err != nil {
						continue
					}
					sessions.Add(1)
					go func() {
						defer channel.Close()
						defer sessions.Add(-1)
						f.handle(channel, requests)
					}()
				}
			}()
		}
	}()
	t.Cleanup(func() {
		listener.Close()
		f.mu.Lock()
		defer f.mu.Unlock()
		for _, conn := range f.connections {
			conn.Close()
		}
	})
	return f
}
func (f *fakeServer) handle(channel ssh.Channel, requests <-chan *ssh.Request) {
	for req := range requests {
		switch req.Type {
		case "subsystem":
			req.Reply(true, nil)
			if server, err := sftp.NewServer(channel, sftp.ReadOnly()); err == nil {
				defer server.Close()
				_ = server.Serve()
			}
			return
		case "pty-req", "window-change":
			req.Reply(true, nil)
		case "exec":
			var payload struct{ Command string }
			_ = ssh.Unmarshal(req.Payload, &payload)
			cmd := payload.Command
			f.mu.Lock()
			f.commands = append(f.commands, cmd)
			runner := f.runCommand
			stream := f.aiStream
			resourceStream := f.resourceStream
			scrollStream := f.scrollStream
			f.mu.Unlock()
			req.Reply(true, nil)
			status := uint32(0)
			switch {
			case scrollStream != nil && cmd == "exec sh -c "+quoteSh(scrollScript()):
				scrollStream(channel)
			case resourceStream != nil && cmd == linuxResourceCommand(linuxResources):
				resourceStream(channel)
			case stream != nil && strings.HasPrefix(cmd, "exec python3 -I -u -c "+quoteSh(aiListener)):
				stream(channel)
			case strings.HasPrefix(cmd, "python3 -I -c "+quoteSh(aiConfig)):
				io.WriteString(channel, `[{"tool":"codex","enabled":true}]`)
			case runner != nil && strings.Contains(cmd, "tmux ") && !strings.Contains(cmd, "attach-session"):
				output, err := runner(cmd)
				if err != nil {
					status = 1
					io.WriteString(channel.Stderr(), err.Error())
				}
				io.WriteString(channel, output)
			case strings.HasPrefix(cmd, "powershell.exe") || strings.HasPrefix(cmd, "cmd.exe"):
				status = 127
			case cmd == supportProbe:
				io.WriteString(channel, "tmux\n")
			case strings.Contains(cmd, "list-sessions"):
				io.WriteString(channel, "work|1|0|123\n")
			case strings.Contains(cmd, "attach-session"):
				io.WriteString(channel, "初始🙂")
				go func() {
					for r := range requests {
						r.Reply(true, nil)
					}
				}()
				_, _ = io.Copy(channel, channel)
				return
			}
			channel.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{status}))
			return
		}
	}
}
func inputFor(f *fakeServer) ConnectInput {
	return ConnectInput{Host: "127.0.0.1", Port: f.listener.Addr().(*net.TCPAddr).Port, Username: "test", AuthMethod: "password", Password: "secret"}
}

func TestCommandCancellationKeepsSSHAlive(t *testing.T) {
	f := startSSH(t, nil)
	entered := make(chan struct{})
	f.mu.Lock()
	f.resourceStream = func(ch ssh.Channel) {
		close(entered)
		// session.Run with nil stdin sends EOF immediately. Keep this fake
		// command alive until cancellation actually closes the SSH channel.
		for {
			if _, err := io.WriteString(ch, "sample\n"); err != nil {
				return
			}
			time.Sleep(time.Millisecond)
		}
	}
	f.mu.Unlock()
	c := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	if _, err := c.Connect(inputFor(f)); err != nil {
		t.Fatal(err)
	}
	conn, _ := c.current()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := execCommandContext(ctx, conn.client, linuxResourceCommand(linuxResources))
		done <- err
	}()
	select {
	case <-entered:
		cancel()
	case <-time.After(3 * time.Second):
		t.Fatal("did not start command")
	}
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("cancelled command did not return")
	}
	if _, err := c.ListSessions(); err != nil {
		t.Fatal(err)
	}
}

func TestTerminalTakesIdleScrollChannelSlot(t *testing.T) {
	server := startSSH(t, nil)
	server.mu.Lock()
	server.scrollStream = func(ch ssh.Channel) {
		_, _ = io.WriteString(ch, "%1|100|0|24|0\n")
		_, _ = io.Copy(io.Discard, ch)
	}
	server.mu.Unlock()
	c := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	if _, err := c.Connect(inputFor(server)); err != nil {
		t.Fatal(err)
	}
	first, err := c.OpenSession(CreateSessionInput{Name: "work"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.GetTerminalScrollState(first.TerminalID); err != nil {
		t.Fatal(err)
	}
	server.mu.Lock()
	server.rejectNext = true
	server.mu.Unlock()
	if _, err := c.OpenSession(CreateSessionInput{Name: "second"}); err != nil {
		t.Fatal("idle scroll channel not released", err)
	}
	if err := c.WriteTerminal(first.TerminalID, "still here"); err != nil {
		t.Fatal(err)
	}
}

func TestSSHKeepaliveLatency(t *testing.T) {
	// The fake server rejects unknown requests. A rejection is still an SSH round trip.
	f := startSSH(t, nil)
	samples := make(chan int64, 1)
	c := New(func(e TerminalEvent) {
		if e.Type == "latency" {
			samples <- e.LatencyMS
		}
	}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	if _, err := c.Connect(inputFor(f)); err != nil {
		t.Fatal(err)
	}
	select {
	case ms := <-samples:
		if ms < 1 {
			t.Fatalf("invalid latency %d ms", ms)
		}
		if _, err := c.ListSessions(); err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("missing first latency sample")
	}
}

func TestSSHSessionLifecycle(t *testing.T) {
	f := startSSH(t, nil)
	events := make(chan TerminalEvent, 64)
	c := New(func(e TerminalEvent) { events <- e }, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	info, err := c.Connect(inputFor(f))
	if err != nil || info.Backend != "tmux" {
		t.Fatal(info, err)
	}
	sessions, err := c.ListSessions()
	if err != nil || len(sessions) != 1 {
		t.Fatal(sessions, err)
	}
	opened, err := c.OpenSession(CreateSessionInput{Name: "work"})
	if err != nil {
		t.Fatal(err)
	}
	c.ReadyTerminal(opened.TerminalID)
	if err = c.WriteTerminal(opened.TerminalID, "echo-input"); err != nil {
		t.Fatal(err)
	}
	var output []byte
	timeout := time.After(5 * time.Second)
	for !strings.Contains(string(output), "echo-input") {
		select {
		case event := <-events:
			if event.Type == "data" {
				raw, e := base64.StdEncoding.DecodeString(event.Data)
				if e != nil {
					t.Fatal(e)
				}
				output = append(output, raw...)
			}
		case <-timeout:
			t.Fatal("terminal timed out", string(output))
		}
	}
	if !strings.HasPrefix(string(output), "初始🙂") {
		t.Fatal("replay lost", string(output))
	}
	if err = c.ResizeTerminal(opened.TerminalID, 100, 40); err != nil {
		t.Fatal(err)
	}
	c.CloseTerminal(opened.TerminalID)
	if err = c.WriteTerminal(opened.TerminalID, "x"); err == nil {
		t.Fatal("closed terminal accepted input")
	}
	// Reconnect while the old monitor is finishing; it must not clear the new connection.
	if _, err = c.Connect(inputFor(f)); err != nil {
		t.Fatal(err)
	}
	if _, err = c.ListSessions(); err != nil {
		t.Fatal(err)
	}
	c.Disconnect()
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, cmd := range f.commands {
		if strings.Contains(cmd, "kill-session") {
			t.Fatal("detach killed remote session")
		}
	}
}
func TestSSHPrivateKeyAndAuthFailure(t *testing.T) {
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	key, _ := ssh.NewSignerFromKey(private)
	f := startSSH(t, key.PublicKey())
	block, err := ssh.MarshalPrivateKeyWithPassphrase(private, "test", []byte("phrase"))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "key")
	if err = os.WriteFile(path, pem.EncodeToMemory(block), 0600); err != nil {
		t.Fatal(err)
	}
	c := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	input := inputFor(f)
	input.Password = "wrong"
	if _, err = c.Connect(input); err == nil {
		t.Fatal("bad password accepted")
	}
	input.AuthMethod = "privateKey"
	input.PrivateKeyPath = path
	input.Passphrase = "phrase"
	if _, err = c.Connect(input); err != nil {
		t.Fatal(err)
	}
	// Recovery has the key path but deliberately no stored passphrase.
	prompted := 0
	recovered := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), func(kind, prompt string, secret bool) (string, error) {
		if kind != "passphrase" || !secret {
			t.Errorf("unexpected credential request: %s", kind)
		}
		prompted++
		return "phrase", nil
	}, nil)
	defer recovered.Disconnect()
	input.Passphrase = ""
	if _, err = recovered.Connect(input); err != nil {
		t.Fatal(err)
	}
	if prompted != 1 {
		t.Fatalf("passphrase prompts: %d", prompted)
	}
}

func TestAuthURLIsOpenedOncePerConnection(t *testing.T) {
	var opened []string
	c := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), nil, func(value string) {
		opened = append(opened, value)
	})
	c.openURLs("Authenticate at https://login.tailscale.com/a/test")
	c.openURLs("Again: https://login.tailscale.com/a/test")
	if len(opened) != 1 {
		t.Fatalf("authentication URL opened %d times", len(opened))
	}
}

func TestNativeConsoleReattachHistory(t *testing.T) {
	var events []TerminalEvent
	term := &terminal{id: "native", retainHistory: true, emit: func(event TerminalEvent) { events = append(events, event) }}
	term.Write([]byte("before-ready"))
	term.markReady()
	term.Write([]byte("-attached"))
	if len(events) != 2 {
		t.Fatal("live data was replayed twice", events)
	}
	term.mu.Lock()
	term.ready = false
	term.mu.Unlock()
	term.Write([]byte("-detached"))
	if len(events) != 2 {
		t.Fatal("detached console emitted live output")
	}
	term.markReady()
	term.markReady()
	if len(events) != 3 {
		t.Fatal("reattach replayed more than once", events)
	}
	data, err := base64.StdEncoding.DecodeString(events[2].Data)
	if err != nil || string(data) != "before-ready-attached-detached" {
		t.Fatal("history lost", string(data), err)
	}
}

func TestWindowHandoffReplaysHistoryAndBufferedOutput(t *testing.T) {
	var events []TerminalEvent
	term := &terminal{id: "view", retainHistory: true, emit: func(e TerminalEvent) { events = append(events, e) }}
	client := &Client{terminals: map[string]*terminal{"view": term}}
	term.Write([]byte("before"))
	term.markReady()
	events = nil
	client.SuspendTerminalView("view")
	term.Write([]byte("-during"))
	if len(events) != 0 {
		t.Fatal("handoff output must be buffered")
	}
	term.markReady()
	if len(events) != 1 {
		t.Fatalf("expected one replay, got %d", len(events))
	}
	data, err := base64.StdEncoding.DecodeString(events[0].Data)
	if err != nil || string(data) != "before-during" {
		t.Fatalf("bad replay %q: %v", data, err)
	}
	term.Write([]byte("-after"))
	if len(events) != 2 {
		t.Fatal("live output did not resume")
	}
	if !events[0].Replay || events[1].Replay {
		t.Fatal("window replay must be distinguishable from live clipboard requests")
	}
}

func TestSessionNamesDoNotCollide(t *testing.T) {
	for _, name := range []string{"训练", "评估", "训练_2", strings.Repeat("模", 60)} {
		command, err := sessionCommand("tmux", name, "", false)
		if err != nil || !strings.Contains(command, "-s "+quoteSh(name)) || !strings.Contains(command, "-t "+quoteSh("="+name)) {
			t.Fatal(name, command, err)
		}
	}
	for _, name := range []string{"训练 评估", "all's well", strings.Repeat("x", 80)} {
		command, err := sessionCommand("tmux", name, "", true)
		if err != nil || !strings.HasSuffix(command, quoteSh("="+name)) {
			t.Fatal(command, err)
		}
	}
	if _, err := sessionCommand("screen", "train.v1", "", false); err != nil {
		t.Fatal(err)
	}
}
