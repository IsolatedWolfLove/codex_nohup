package sshclient

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"nohop-codex/internal/history"

	"github.com/google/uuid"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

const (
	maxHistory       = history.Limit
	emitCoalesceWait = 3 * time.Millisecond
	emitBatchLimit   = 128 * 1024
)

type terminal struct {
	// Visibility and in-flight file pastes are protected by Client.mu.
	visibilityRevision uint64
	hiddenSince        time.Time
	idle               *time.Timer
	uploads            int
	outputMu           sync.Mutex
	flow               *outputFlow
	mu                 sync.Mutex
	writeMu            sync.Mutex
	scrollPane         string // Protected by writeMu; only modes entered by our scrollbar.
	session            terminalSession
	stdin              io.WriteCloser
	name               string
	ready              bool
	ended              bool
	closed             bool
	retainHistory      bool
	coalesce           time.Duration
	pending            []byte
	lastEmit           time.Time
	flushScheduled     bool
	flushTimer         *time.Timer
	buffer             []byte
	history            history.Window
	exitError          string
	emit               func(TerminalEvent)
	id                 string
}

func (t *terminal) flushLocked() {
	if t.flushTimer != nil {
		t.flushTimer.Stop()
		t.flushTimer = nil
	}
	t.flushScheduled = false
	if len(t.pending) == 0 || t.closed || !t.ready {
		t.pending = nil
		return
	}
	t.sendDataLocked(t.pending, false, false)
	t.pending = t.pending[:0]
	t.lastEmit = time.Now()
}

func (t *terminal) flushPending() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.flushLocked()
}

func (t *terminal) finish(err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed || t.ended {
		return
	}
	t.ended = true
	var exit *ssh.ExitError
	if err != nil && (!errors.As(err, &exit) || exit.ExitStatus() != 0) {
		t.exitError = err.Error()
	}
	if t.ready {
		t.flushLocked()
		if t.flow != nil {
			t.fillReplayLocked()
			t.flow.changed.Broadcast()
		} else {
			t.emitEnd()
		}
	}
}
func (t *terminal) emitEnd() {
	if t.exitError != "" {
		t.emit(TerminalEvent{Type: "error", TerminalID: t.id, Message: t.exitError})
	}
	t.emit(TerminalEvent{Type: "exit", TerminalID: t.id})
}
func (t *terminal) close() {
	t.mu.Lock()
	t.closed = true
	t.buffer = nil
	t.history = history.Window{}
	t.suspendLocked()
	t.mu.Unlock()
	_ = t.session.Close()
}

type connection struct {
	recoveryMu    sync.Mutex
	parkIdle      func() bool
	sftpIdle      *time.Timer
	scroll        scrollChannel
	policy        transferPolicy
	pool          *transferPool
	transferSlots chan struct{}
	local         bool
	client        *ssh.Client
	proxies       []*ssh.Client
	fileRoute     []filePeer
	closeOnce     sync.Once
	info          ConnectionInfo
	agentMu       sync.Mutex
	agentPath     string
	winCmd        bool
	browseMu      sync.RWMutex // Held for the entire directory lookup, including symlink stats.
	sftpMu        sync.Mutex
	aiMu          sync.Mutex
	aiCancel      func()
	aiTools       string
	aiGeneration  uint64
	sftp          *sftp.Client
	resourceMu    sync.Mutex
	resources     *resourceChannel
	done          chan struct{}
}
type Client struct {
	instanceID    string
	op            sync.Mutex // Serializes connect/disconnect and remote control operations.
	mu            sync.Mutex
	urlMu         sync.Mutex
	conn          *connection
	cancelConnect context.CancelFunc
	forwards      map[string]*portForward
	terminals     map[string]*terminal
	parked        map[string]string
	writingTemp   sync.Map // UUIDs of screenshots and dropped files still being written.
	emit          func(TerminalEvent)
	agentBinary   []byte
	hostKey       HostKeyVerifier
	credential    CredentialCallback
	openURL       func(string)
	seenURLs      map[string]struct{}
}

type HostKeyVerifier func(context.Context, string, net.Addr, ssh.PublicKey) error
type CredentialCallback func(context.Context, string, string, bool) (string, error)

func New(emit func(TerminalEvent), binary []byte, hostKey ssh.HostKeyCallback, credential func(string, string, bool) (string, error), openURL func(string)) *Client {
	var verify HostKeyVerifier
	if hostKey != nil {
		verify = func(_ context.Context, host string, remote net.Addr, key ssh.PublicKey) error {
			return hostKey(host, remote, key)
		}
	}
	var request CredentialCallback
	if credential != nil {
		request = func(_ context.Context, kind, prompt string, secret bool) (string, error) {
			return credential(kind, prompt, secret)
		}
	}
	return NewWithAuth(emit, binary, verify, request, openURL)
}

// NewWithAuth gives every hop its own cancellation scope for interactive prompts.
func NewWithAuth(emit func(TerminalEvent), binary []byte, hostKey HostKeyVerifier, credential CredentialCallback, openURL func(string)) *Client {
	if credential == nil {
		credential = func(context.Context, string, string, bool) (string, error) {
			return "", errors.New("认证信息不可用")
		}
	}
	if openURL == nil {
		openURL = func(string) {}
	}
	return &Client{instanceID: uuid.NewString(), emit: emit, agentBinary: binary, hostKey: hostKey, credential: credential, openURL: openURL, terminals: map[string]*terminal{}, seenURLs: map[string]struct{}{}}
}
func (c *Client) InstanceID() string { return c.instanceID }

func (c *Client) Connect(input ConnectInput) (ConnectionInfo, error) {
	return c.ConnectWithProgress(input, nil)
}

func (c *Client) ConnectWithProgress(input ConnectInput, report func(ConnectionProgress)) (ConnectionInfo, error) {
	c.op.Lock()
	defer c.op.Unlock()
	c.disconnect()
	if report == nil {
		report = func(ConnectionProgress) {}
	}
	if input.Local {
		return c.connectLocal()
	}
	c.urlMu.Lock()
	c.seenURLs = map[string]struct{}{}
	c.urlMu.Unlock()
	if strings.TrimSpace(input.Host) == "" || strings.TrimSpace(input.Username) == "" {
		return ConnectionInfo{}, errors.New("请输入主机和用户名")
	}
	if input.Port == 0 {
		input.Port = 22
	}
	if input.Port < 1 || input.Port > 65535 {
		return ConnectionInfo{}, errors.New("端口必须在 1–65535 之间")
	}
	ctx, cancel := context.WithCancel(context.Background())
	c.mu.Lock()
	c.cancelConnect = cancel
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		c.cancelConnect = nil
		c.mu.Unlock()
		cancel()
	}()
	conn := &connection{done: make(chan struct{}), transferSlots: make(chan struct{}, 4)}
	ok := false
	defer func() {
		if !ok {
			conn.closeTransport()
		}
	}()
	if err := c.connectTransport(ctx, conn, input, report); err != nil {
		return ConnectionInfo{}, err
	}
	report(ConnectionProgress{ConnectionID: input.ConnectionID, Phase: "probe", Jumps: len(conn.proxies)})
	client := conn.client
	// A server may accept SSH but never acknowledge a probe's NewSession.
	probeCtx, cancelProbe := context.WithTimeout(ctx, 30*time.Second)
	defer cancelProbe()
	stopProbe := context.AfterFunc(probeCtx, conn.closeTransport)
	// A POSIX shell can identify its backend in one command. Probe Windows
	// only if that failed, including on servers allowing a single session.
	linux, linuxErr := execCommandContext(probeCtx, client, supportProbe)
	var windows commandResult
	var windowsErr error
	if linuxErr != nil || linux.code != 0 {
		windows, windowsErr = execCommandContext(probeCtx, client, windowsProbe)
	}
	stopProbe()
	if err := probeCtx.Err(); err != nil {
		return ConnectionInfo{}, fmt.Errorf("检测远端环境失败：%w", err)
	}
	info := ConnectionInfo{InstanceID: c.instanceID, ServerIdentity: conn.routeIdentity(), Platform: "linux", Host: input.Host, Backend: "none"}
	if linuxErr == nil && linux.code == 0 {
		info.Backend = parseBackend(linux.stdout)
	} else if windowsErr == nil && windows.code == 0 && strings.Contains(windows.stdout, "nohop-windows") {
		info.Platform = "windows"
		info.Backend = "conpty"
	} else if linuxErr != nil {
		return ConnectionInfo{}, linuxErr
	} else if windowsErr != nil {
		return ConnectionInfo{}, windowsErr
	}
	conn.info = info
	conn.parkIdle = func() bool { return c.parkBackground(conn, nil) }
	c.mu.Lock()
	c.conn = conn
	c.mu.Unlock()
	ok = true
	go c.monitor(conn)
	go c.keepalive(conn)
	return info, nil
}

func (c *Client) sshClientConfig(ctx context.Context, input ConnectInput, auths []ssh.AuthMethod) *ssh.ClientConfig {
	verify := func(host string, remote net.Addr, key ssh.PublicKey) error {
		return c.hostKey(ctx, host, remote, key)
	}
	keyboard := ssh.KeyboardInteractive(func(_ string, instruction string, questions []string, echoes []bool) ([]string, error) {
		c.openURLs(instruction)
		answers := make([]string, len(questions))
		for i, question := range questions {
			c.openURLs(question)
			answer, err := c.credential(ctx, "interactive", strings.TrimSpace(instruction+"\n"+question), i >= len(echoes) || !echoes[i])
			if err != nil {
				return nil, err
			}
			answers[i] = answer
		}
		return answers, nil
	})
	auths = append(auths, keyboard)
	return &ssh.ClientConfig{User: input.Username, Auth: auths, HostKeyCallback: verify, Timeout: 20 * time.Second, BannerCallback: func(message string) error { c.openURLs(message); return nil }}
}

func (c *Client) openURLs(message string) {
	for _, field := range strings.Fields(message) {
		value := strings.TrimRight(field, ".,;)]}")
		if !strings.HasPrefix(value, "https://") && !strings.HasPrefix(value, "http://") {
			continue
		}
		c.urlMu.Lock()
		_, seen := c.seenURLs[value]
		if !seen {
			c.seenURLs[value] = struct{}{}
		}
		c.urlMu.Unlock()
		if !seen {
			c.openURL(value)
		}
	}
}
func (c *Client) monitor(conn *connection) {
	_ = conn.client.Wait()
	conn.scroll.close()
	conn.closeResources("", nil)
	conn.closeSFTP()
	conn.closeTransport()
	close(conn.done)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn != conn {
		return
	}
	c.conn = nil
	c.emit(TerminalEvent{Type: "disconnected"})
	for _, t := range c.terminals {
		t.finish(nil)
	}
}
func (c *Client) keepalive(conn *connection) {
	// Get the first measurement soon after connect. Each subsequent sample
	// reuses the keepalive reply, including an SSH request-failure reply.
	nextProbe := time.NewTimer(time.Second)
	defer nextProbe.Stop()
	for {
		select {
		case <-conn.done:
			return
		case <-nextProbe.C:
			result := make(chan error, 1)
			started := time.Now()
			go func() { _, _, err := conn.client.SendRequest("keepalive@openssh.com", true, nil); result <- err }()
			timer := time.NewTimer(30 * time.Second)
			select {
			case <-conn.done:
				timer.Stop()
				return
			case err := <-result:
				elapsed := time.Since(started)
				timer.Stop()
				if err != nil {
					conn.closeTransport()
					return
				}
				if current, _ := c.current(); current != conn {
					return
				}
				conn.policy.observeRTT(elapsed)
				c.emit(TerminalEvent{Type: "latency", LatencyMS: max(int64(1), elapsed.Round(time.Millisecond).Milliseconds())})
				nextProbe.Reset(10 * time.Second)
			case <-timer.C:
				conn.closeTransport()
				return
			}
		}
	}
}
func (c *Client) disconnect() {
	c.mu.Lock()
	conn := c.conn
	c.conn = nil
	ts := c.terminals
	for _, t := range ts {
		t.stopIdle()
	}
	c.parked = nil
	forwards := c.forwards
	c.forwards = nil
	c.terminals = map[string]*terminal{}
	c.mu.Unlock()
	for _, t := range ts {
		t.writeMu.Lock()
		_ = t.leaveHistory(conn)
		t.writeMu.Unlock()
		t.finish(nil)
		t.close()
	}
	if conn != nil && conn.local {
		close(conn.done)
	}
	if conn != nil && !conn.local {
		conn.scroll.close()
		conn.closeResources("", nil)
		// A pending SFTP subsystem handshake holds sftpMu. Unblock it before
		// waiting for the cached client, even if the remote has stopped replying.
		conn.closeTransport()
		conn.closeSFTP()
	}
	for _, f := range forwards {
		f.close()
	}
}
func (c *Client) Disconnect() {
	// A pending Connect owns op. Cancel network I/O before waiting on it.
	c.mu.Lock()
	cancel := c.cancelConnect
	c.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	c.op.Lock()
	defer c.op.Unlock()
	c.disconnect()
}
func (c *Client) current() (*connection, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn == nil {
		return nil, errors.New("尚未连接服务器")
	}
	return c.conn, nil
}

type commandResult struct {
	stdout, stderr string
	code           int
}

func execCommandContext(ctx context.Context, client *ssh.Client, cmd string) (commandResult, error) {
	if err := ctx.Err(); err != nil {
		return commandResult{}, err
	}
	session, err := client.NewSession()
	if err != nil {
		return commandResult{}, err
	}
	return runSessionCommand(ctx, session, cmd)
}

func runSessionCommand(ctx context.Context, session *ssh.Session, cmd string) (commandResult, error) {
	defer session.Close()
	if err := ctx.Err(); err != nil {
		return commandResult{}, err
	}
	var out, stderr bytes.Buffer
	session.Stdout = &out
	session.Stderr = &stderr
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { _ = session.Close() })
	defer stop()
	err := session.Run(cmd)
	if ctx.Err() != nil {
		return commandResult{}, ctx.Err()
	}
	code := 0
	if err != nil {
		var exit *ssh.ExitError
		if !errors.As(err, &exit) {
			return commandResult{}, err
		}
		code = exit.ExitStatus()
	}
	return commandResult{out.String(), stderr.String(), code}, nil
}
func checked(result commandResult, err error) (commandResult, error) {
	if err != nil {
		return result, err
	}
	if result.code != 0 {
		return result, fmt.Errorf("远端命令失败（%d）：%s", result.code, strings.TrimSpace(result.stderr))
	}
	return result, nil
}
func (c *Client) ListSessions() ([]PersistentSession, error) {
	return c.listSessions(false)
}

// ProbeSessions may reuse a controller or a free channel, but must not park
// another terminal to check whether a sleeping or exited session still exists.
func (c *Client) ProbeSessions() ([]PersistentSession, error) {
	return c.listSessions(true)
}

func (c *Client) listSessions(passive bool) ([]PersistentSession, error) {
	conn, err := c.current()
	if err != nil {
		return nil, err
	}
	if conn.local && conn.info.Backend == "local" {
		return c.localConsoleSessions(), nil
	}
	if !conn.local && conn.info.Backend == "tmux" {
		if list, ok := conn.scroll.list(); ok {
			return parseSessions("tmux", list)
		}
	}
	cmd := listCommand(conn.info.Backend)
	if conn.info.Platform == "windows" {
		path, winCmd, err := c.ensureAgent(conn)
		if err != nil {
			return nil, err
		}
		cmd = buildAgentCmd(path, winCmd, "list")
	}
	if cmd == "" {
		return []PersistentSession{}, nil
	}
	var r commandResult
	if passive && !conn.local {
		r, err = execCommandContext(context.Background(), conn.client, cmd)
	} else {
		r, err = execConnectionCommand(conn, cmd)
	}
	if err != nil {
		return nil, err
	}
	if conn.info.Platform == "windows" {
		if _, err := checked(r, nil); err != nil {
			return nil, err
		}
		items := []PersistentSession{}
		if err = json.Unmarshal([]byte(r.stdout), &items); err != nil {
			return nil, err
		}
		if items == nil {
			items = []PersistentSession{}
		}
		for i := range items {
			items[i].Backend = "conpty"
		}
		return items, nil
	}
	return parseSessions(conn.info.Backend, r)
}
func (c *Client) OpenSession(input CreateSessionInput) (TerminalOpened, error) {
	conn, err := c.current()
	if err != nil {
		return TerminalOpened{}, err
	}
	name := input.Name
	if err := validateSessionName(conn.info.Backend, name, input.ExistingOnly); err != nil {
		return TerminalOpened{}, err
	}
	if conn.local {
		return c.openLocalSession(conn, input)
	}
	cols, rows := dimension(input.Cols, 120), dimension(input.Rows, 32)
	var cmd string
	if conn.info.Platform == "windows" {
		path, winCmd, e := c.ensureAgent(conn)
		if e != nil {
			return TerminalOpened{}, e
		}
		args := []string{"attach", "--name", name, "--cols", strconv.Itoa(cols), "--rows", strconv.Itoa(rows)}
		if input.ExistingOnly {
			args = append(args, "--existing", "1")
		} else if cwd := strings.TrimSpace(input.Cwd); cwd != "" {
			if winCmd {
				args = append(args, "--cwd-b64", base64.StdEncoding.EncodeToString([]byte(cwd)))
			} else {
				args = append(args, "--cwd", cwd)
			}
		}
		cmd = buildAgentCmd(path, winCmd, args...)
	} else {
		cmd, err = sessionCommand(conn.info.Backend, name, input.Cwd, input.ExistingOnly)
		if err != nil {
			return TerminalOpened{}, err
		}
	}
	session, err := conn.newSession(context.Background())
	if err != nil {
		return TerminalOpened{}, err
	}
	ok := false
	defer func() {
		if !ok {
			session.Close()
		}
	}()
	// The Windows agent owns a ConPTY. An additional SSH PTY can turn one Enter
	// into CR+LF, which PowerShell reads as an extra continuation line.
	if conn.info.Platform != "windows" {
		if err = session.RequestPty("xterm-256color", rows, cols, ssh.TerminalModes{ssh.ECHO: 1, ssh.TTY_OP_ISPEED: 14400, ssh.TTY_OP_OSPEED: 14400}); err != nil {
			return TerminalOpened{}, err
		}
	}
	stdin, err := session.StdinPipe()
	if err != nil {
		return TerminalOpened{}, err
	}
	var random [16]byte
	if _, err = rand.Read(random[:]); err != nil {
		return TerminalOpened{}, err
	}
	id := hex.EncodeToString(random[:])
	t := &terminal{id: id, name: name, session: session, stdin: stdin, emit: c.emit, retainHistory: true, coalesce: emitCoalesceWait}
	session.Stdout = t
	session.Stderr = t
	started := make(chan error, 1)
	go func() { started <- session.Start(cmd) }()
	select {
	case err = <-started:
	case <-time.After(12 * time.Second):
		_ = session.Close()
		return TerminalOpened{}, errors.New("启动远端终端超时，请检查 tmux/screen 和 SSH 服务状态")
	}
	if err != nil {
		return TerminalOpened{}, err
	}
	c.mu.Lock()
	if c.conn != conn {
		c.mu.Unlock()
		return TerminalOpened{}, errors.New("连接已经断开")
	}
	c.terminals[id] = t
	c.mu.Unlock()
	ok = true
	go func() { t.finish(session.Wait()) }()
	return TerminalOpened{TerminalID: id, SessionName: name, Backend: conn.info.Backend}, nil
}
func (c *Client) getTerminal(id string) *terminal {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.terminals[id]
}
func (c *Client) WriteTerminal(id, data string) error {
	t := c.getTerminal(id)
	if t == nil {
		return errors.New("终端已经断开")
	}
	if conn, _ := c.current(); conn != nil && !conn.local {
		conn.policy.input()
	}
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	if t.scrollPane != "" {
		conn, err := c.current()
		if err != nil {
			return err
		}
		if err := t.leaveHistory(conn); err != nil {
			return err
		}
	}
	_, err := io.WriteString(t.stdin, data)
	return err
}
func (c *Client) ReadyTerminal(id string) {
	if t := c.getTerminal(id); t != nil {
		t.markReady()
	}
}
func (c *Client) CloseTerminal(id string) {
	c.mu.Lock()
	if c.conn != nil && c.conn.local && c.conn.info.Backend == "local" {
		t := c.terminals[id]
		if t != nil {
			t.mu.Lock()
			t.suspendLocked()
			if t.ended {
				delete(c.terminals, id)
			}
			t.mu.Unlock()
		}
		c.mu.Unlock()
		return
	}
	t := c.terminals[id]
	delete(c.terminals, id)
	delete(c.parked, id)
	if t != nil {
		t.stopIdle()
	}
	conn, last := c.conn, len(c.terminals) == 0
	c.mu.Unlock()
	if t != nil {
		t.writeMu.Lock()
		_ = t.leaveHistory(conn)
		t.writeMu.Unlock()
		t.close()
		if last && conn != nil {
			conn.scroll.close()
		}
	}
}
func (c *Client) ResizeTerminal(id string, cols, rows int) error {
	t := c.getTerminal(id)
	if t == nil {
		return nil
	}
	cols = dimension(cols, 120)
	rows = dimension(rows, 32)
	if err := t.session.WindowChange(rows, cols); err != nil {
		return err
	}
	conn, err := c.current()
	if err != nil {
		return err
	}
	if conn.local {
		return nil
	}
	if conn.info.Platform == "windows" {
		_, err = c.agentCommand(conn, "resize", "--name", t.name, "--cols", strconv.Itoa(cols), "--rows", strconv.Itoa(rows))
		return err
	}
	return nil
}
func (c *Client) KillSession(name string) error {
	conn, err := c.current()
	if err != nil {
		return err
	}
	if conn.local && conn.info.Backend == "local" {
		c.mu.Lock()
		var targets []*terminal
		for id, t := range c.terminals {
			if t.name == name {
				targets = append(targets, t)
				delete(c.terminals, id)
			}
		}
		c.mu.Unlock()
		for _, t := range targets {
			t.finish(nil)
			t.close()
		}
		return nil
	}
	if conn.info.Platform == "windows" {
		if err := validateSessionName(conn.info.Backend, name, true); err != nil {
			return err
		}
		_, err = c.agentCommand(conn, "kill", "--name", name)
		return err
	}
	cmd, err := killCommand(conn.info.Backend, name)
	if err != nil {
		return err
	}
	_, err = checked(execConnectionCommand(conn, cmd))
	return err
}

// SuspendTerminalView buffers output during a handoff between native windows.
// It leaves the PTY, process and SSH attachment running.
func (c *Client) SuspendTerminalView(id string) {
	if t := c.getTerminal(id); t != nil {
		t.mu.Lock()
		t.suspendLocked()
		t.mu.Unlock()
	}
}
