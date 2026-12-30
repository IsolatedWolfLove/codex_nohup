package sshclient

import (
	"errors"
	"fmt"
	"io"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestIdleChannelPriority(t *testing.T) {
	server := startSSH(t, nil)
	server.mu.Lock()
	server.maxSessions = 10
	server.aiStream = func(ch ssh.Channel) {
		io.WriteString(ch, "ready\n")
		io.Copy(io.Discard, ch)
	}
	server.mu.Unlock()
	events := make(chan TerminalEvent, 30)
	c := New(func(e TerminalEvent) {
		if e.Type != "latency" {
			events <- e
		}
	}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	if _, err := c.Connect(inputFor(server)); err != nil {
		t.Fatal(err)
	}
	conn, _ := c.current()
	open := func(i int) string {
		t.Helper()
		tab, err := c.OpenSession(CreateSessionInput{Name: fmt.Sprintf("work%d", i)})
		if err != nil {
			t.Fatal(err)
		}
		return tab.TerminalID
	}
	ids := make([]string, 8)
	for i := range ids {
		ids[i] = open(i)
	}
	if _, err := c.ConfigureAI("sync", "", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := c.ResolveHome(t.Context()); err != nil {
		t.Fatal(err)
	}
	// The foreground and detached windows never opt in to eviction. Switching
	// away and back also invalidates already queued callbacks and stale RPCs.
	c.SetTerminalBackground(ids[0], true, 1)
	old := c.getTerminal(ids[0]).idle
	c.SetTerminalBackground(ids[0], false, 3)
	c.SetTerminalBackground(ids[0], true, 2)
	if c.parkBackground(conn, old) {
		t.Fatal("stale timer detached the foreground")
	}
	c.SetTerminalBackground(ids[2], true, 4)
	c.SetTerminalBackground(ids[3], true, 5)
	c.SetTerminalBackground(ids[4], true, 6)
	c.SetTerminalBackground(ids[2], false, 7)
	c.SetTerminalBackground(ids[2], true, 8)
	// 8 PTYs, 1 listener and 1 directory cache. Only the cache is expendable.
	if _, err := c.ListSessions(); err != nil {
		t.Fatal(err)
	}
	if conn.sftp != nil || len(events) != 0 {
		t.Fatal("listing should only release the idle SFTP client")
	}
	ninth := open(8)
	if _, err := c.ProbeSessions(); !channelRejected(err) || len(events) != 0 {
		t.Fatalf("a passive session check must not evict a terminal: %v", err)
	}
	for range 5 {
		if _, err := c.GetTerminalScrollState(ids[0]); !errors.Is(err, errScrollPressure) {
			t.Fatalf("passive poll opened a fallback or detached a tab: %v", err)
		}
	}
	if len(events) != 0 {
		t.Fatal("passive poll released a terminal")
	}
	tenth := open(9)
	want := func(kind, id string) {
		t.Helper()
		select {
		case got := <-events:
			if got.Type != kind || got.TerminalID != id {
				t.Fatalf("wanted %s %s, got %+v", kind, id, got)
			}
		case <-time.After(time.Second):
			t.Fatalf("missing %s for %s", kind, id)
		}
	}
	want("parked", ids[3])
	if c.HasTerminal(ids[3]) || c.WriteTerminal(ids[3], "stale") == nil {
		t.Fatal("parked tab accepted input")
	}
	c.dispatchAI(conn, []byte(`["work3","codex","waiting"]`))
	want("ai", ids[3])
	c.CloseTerminal(ids[3])
	c.dispatchAI(conn, []byte(`["work3","codex","done"]`))
	if len(events) != 0 {
		t.Fatal("closed tab still receiving notifications")
	}
	_, unpin := c.pinUpload(ids[4])
	if _, err := c.ResolveHome(t.Context()); err != nil {
		t.Fatal(err)
	}
	want("parked", ids[2])
	unpin()
	for _, id := range []string{ids[0], ids[1], ids[4], ids[5], ids[6], ids[7], ninth, tenth} {
		if err := c.WriteTerminal(id, "still live"); err != nil {
			t.Fatal(err)
		}
	}
}

func TestBackgroundTimeout(t *testing.T) {
	server := startSSH(t, nil)
	events := make(chan TerminalEvent, 4)
	c := New(func(e TerminalEvent) { events <- e }, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	if _, err := c.Connect(inputFor(server)); err != nil {
		t.Fatal(err)
	}
	tab, err := c.OpenSession(CreateSessionInput{Name: "work"})
	if err != nil {
		t.Fatal(err)
	}
	c.SetTerminalBackground(tab.TerminalID, true, 1)
	c.mu.Lock()
	term := c.terminals[tab.TerminalID]
	scheduled := term.idle != nil && backgroundTimeout == 5*time.Minute
	term.stopIdle()
	c.scheduleIdle(c.conn, term, 10*time.Millisecond)
	c.mu.Unlock()
	if !scheduled {
		t.Fatal("missing five minute timer")
	}
	select {
	case event := <-events:
		if event.Type != "parked" || event.TerminalID != tab.TerminalID {
			t.Fatalf("wrong event %+v", event)
		}
	case <-time.After(900 * time.Millisecond):
		t.Fatal("idle tab stayed attached")
	}
	back, err := c.OpenSession(CreateSessionInput{Name: "work", ExistingOnly: true})
	if err != nil || back.TerminalID == tab.TerminalID {
		t.Fatal("reattach", back, err)
	}
	c.CloseTerminal(tab.TerminalID)
	if err := c.WriteTerminal(back.TerminalID, "live"); err != nil {
		t.Fatal(err)
	}
}

func TestIdleDirectoryExpiry(t *testing.T) {
	server := startSSH(t, nil)
	c := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	if _, err := c.Connect(inputFor(server)); err != nil {
		t.Fatal(err)
	}
	conn, _ := c.current()
	if _, err := c.ResolveHome(t.Context()); err != nil {
		t.Fatal(err)
	}
	old := conn.sftpIdle
	if _, err := c.ResolveHome(t.Context()); err != nil {
		t.Fatal(err)
	}
	if old == nil || conn.expireSFTP(old) {
		t.Fatal("stale expiry released the reused channel")
	}
	conn.browseMu.RLock()
	busy := conn.expireSFTP(conn.sftpIdle)
	conn.browseMu.RUnlock()
	if busy || !conn.expireSFTP(conn.sftpIdle) {
		t.Fatal("only an idle directory channel can expire")
	}
}

func TestSingleChannelServerProbe(t *testing.T) {
	server := startSSH(t, nil)
	server.mu.Lock()
	server.maxSessions = 1
	server.mu.Unlock()
	c := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	info, err := c.Connect(inputFor(server))
	if err != nil || info.Backend != "tmux" {
		t.Fatal(info, err)
	}
	server.mu.Lock()
	defer server.mu.Unlock()
	if len(server.commands) != 1 || server.commands[0] != supportProbe {
		t.Fatal("unexpected probes", server.commands)
	}
}
