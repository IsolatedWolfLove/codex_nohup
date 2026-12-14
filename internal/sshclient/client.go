package sshclient

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

const (
	maxHistory       = 2 * 1024 * 1024
	emitCoalesceWait = 3 * time.Millisecond
	emitBatchLimit   = 64 * 1024
)

type terminal struct {
	mu             sync.Mutex
	writeMu        sync.Mutex
	scrollPane     string // Protected by writeMu; only modes entered by our scrollbar.
	session        terminalSession
	stdin          io.WriteCloser
	name           string
	ready          bool
	ended          bool
	closed         bool
	retainHistory  bool
	coalesce       time.Duration
	pending        []byte
	lastEmit       time.Time
	flushScheduled bool
	flushTimer     *time.Timer
	buffer         []byte
	exitError      string
	emit           func(TerminalEvent)
	id             string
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
	t.emit(TerminalEvent{Type: "data", TerminalID: t.id, Data: base64.StdEncoding.EncodeToString(t.pending)})
	t.pending = nil
	t.lastEmit = time.Now()
}

func (t *terminal) flushPending() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.flushLocked()
}

func (t *terminal) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return len(p), nil
	}
	if !t.ready || t.retainHistory {
		t.buffer = append(t.buffer, p...)
		if len(t.buffer) > maxHistory {
			t.buffer = append([]byte(nil), t.buffer[len(t.buffer)-maxHistory:]...)
		}
	}
	if !t.ready {
		return len(p), nil
	}
	if t.coalesce <= 0 {
		t.emit(TerminalEvent{Type: "data", TerminalID: t.id, Data: base64.StdEncoding.EncodeToString(p)})
		return len(p), nil
	}
	wasEmpty := len(t.pending) == 0
	t.pending = append(t.pending, p...)
	if (wasEmpty && time.Since(t.lastEmit) >= t.coalesce) || len(t.pending) >= emitBatchLimit {
		t.flushLocked()
	} else if !t.flushScheduled {
		t.flushScheduled = true
		t.flushTimer = time.AfterFunc(t.coalesce, t.flushPending)
	}
	return len(p), nil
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
		t.emitEnd()
	}
}
func (t *terminal) emitEnd() {
	if t.exitError != "" {
		t.emit(TerminalEvent{Type: "error", TerminalID: t.id, Message: t.exitError})
	}
	t.emit(TerminalEvent{Type: "exit", TerminalID: t.id})
}
func (t *terminal) markReady() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ready || t.closed {
		return
	}
	if t.flushTimer != nil {
		t.flushTimer.Stop()
		t.flushTimer = nil
	}
	t.flushScheduled = false
	t.pending = nil
	// Replay and live data share this lock and the same event transport, preserving order.
	if len(t.buffer) > 0 {
		t.emit(TerminalEvent{Type: "data", TerminalID: t.id, Data: base64.StdEncoding.EncodeToString(t.buffer), Replay: true})
		if !t.retainHistory {
			t.buffer = nil
		}
	}
	t.ready = true
	if t.ended {
		t.emitEnd()
	}
}
func (t *terminal) close() {
	t.mu.Lock()
	t.closed = true
	t.buffer = nil
	t.pending = nil
	t.flushScheduled = false
	if t.flushTimer != nil {
		t.flushTimer.Stop()
		t.flushTimer = nil
	}
	t.mu.Unlock()
	_ = t.session.Close()
}

type connection struct {
	local        bool
	client       *ssh.Client
	proxy        *ssh.Client
	info         ConnectionInfo
	agentMu      sync.Mutex
	agentPath    string
	winCmd       bool
	sftpMu       sync.Mutex
	aiMu         sync.Mutex
	aiCancel     func()
	aiGeneration uint64
	sftp         *sftp.Client
	resourceMu   sync.Mutex
	resources    *resourceChannel
	done         chan struct{}
}
type Client struct {
	op          sync.Mutex // Serializes connect/disconnect and remote control operations.
	mu          sync.Mutex
	urlMu       sync.Mutex
	conn        *connection
	forwards    map[string]*portForward
	terminals   map[string]*terminal
	writingTemp sync.Map // UUIDs of screenshots and dropped files still being written.
	emit        func(TerminalEvent)
	agentBinary []byte
	hostKey     ssh.HostKeyCallback
	credential  func(kind, prompt string, secret bool) (string, error)
	openURL     func(string)
	seenURLs    map[string]struct{}
}

func New(emit func(TerminalEvent), binary []byte, hostKey ssh.HostKeyCallback, credential func(string, string, bool) (string, error), openURL func(string)) *Client {
	if credential == nil {
		credential = func(string, string, bool) (string, error) { return "", errors.New("认证信息不可用") }
	}
	if openURL == nil {
		openURL = func(string) {}
	}
	return &Client{emit: emit, agentBinary: binary, hostKey: hostKey, credential: credential, openURL: openURL, terminals: map[string]*terminal{}, seenURLs: map[string]struct{}{}}
}
func (c *Client) Connect(input ConnectInput) (ConnectionInfo, error) {
	c.op.Lock()
	defer c.op.Unlock()
	c.disconnect()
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
	var auths []ssh.AuthMethod
	switch input.AuthMethod {
	case "password":
		if input.Password != "" {
			auths = append(auths, ssh.Password(input.Password))
		} else {
			auths = append(auths, ssh.PasswordCallback(func() (string, error) {
				return c.credential("password", fmt.Sprintf("请输入 %s@%s 的密码", input.Username, input.Host), true)
			}))
		}
	case "privateKey":
		keyPath := expandUserPath(input.PrivateKeyPath)
		data, err := os.ReadFile(keyPath)
		if err != nil {
			return ConnectionInfo{}, err
		}
		var signer ssh.Signer
		if input.Passphrase != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase(data, []byte(input.Passphrase))
		} else {
			signer, err = ssh.ParsePrivateKey(data)
			var encrypted *ssh.PassphraseMissingError
			if errors.As(err, &encrypted) {
				pass, promptErr := c.credential("passphrase", "请输入私钥口令："+keyPath, true)
				if promptErr != nil {
					return ConnectionInfo{}, promptErr
				}
				signer, err = ssh.ParsePrivateKeyWithPassphrase(data, []byte(pass))
			}
		}
		if err != nil {
			return ConnectionInfo{}, err
		}
		auths = append(auths, ssh.PublicKeys(signer))
	case "agent":
		socket, err := dialAgent()
		if err != nil {
			return ConnectionInfo{}, err
		}
		defer socket.Close()
		_ = socket.SetDeadline(time.Now().Add(30 * time.Second))
		signers, err := agent.NewClient(socket).Signers()
		if err != nil {
			return ConnectionInfo{}, err
		}
		if len(signers) == 0 {
			return ConnectionInfo{}, errors.New("SSH Agent 中没有可用密钥")
		}
		auths = append(auths, ssh.PublicKeys(signers...))
	case "auto":
		methods, cleanups, err := c.autoAuthMethods(input)
		for _, cleanup := range cleanups {
			defer cleanup()
		}
		if err != nil {
			return ConnectionInfo{}, err
		}
		auths = append(auths, methods...)
	default:
		return ConnectionInfo{}, errors.New("不支持的认证方式")
	}
	if c.hostKey == nil {
		return ConnectionInfo{}, errors.New("缺少主机密钥校验器")
	}
	address := net.JoinHostPort(input.Host, strconv.Itoa(input.Port))
	var raw net.Conn
	var proxyClient *ssh.Client
	var err error
	if input.ProxyJumpHost != "" {
		jumpInput := ConnectInput{Host: input.ProxyJumpHost, Port: input.ProxyJumpPort, Username: input.ProxyJumpUser, AuthMethod: "auto", PrivateKeyPath: input.ProxyJumpKey, PrivateKeyPaths: input.ProxyJumpKeys}
		if jumpInput.Port == 0 {
			jumpInput.Port = 22
		}
		jumpAuths, cleanups, authErr := c.autoAuthMethods(jumpInput)
		if authErr != nil {
			return ConnectionInfo{}, fmt.Errorf("跳板机认证配置失败：%w", authErr)
		}
		for _, cleanup := range cleanups {
			defer cleanup()
		}
		jumpAddress := net.JoinHostPort(jumpInput.Host, strconv.Itoa(jumpInput.Port))
		jumpRaw, dialErr := net.DialTimeout("tcp", jumpAddress, 20*time.Second)
		if dialErr != nil {
			return ConnectionInfo{}, fmt.Errorf("连接跳板机 %s 失败：%w", jumpAddress, dialErr)
		}
		_ = jumpRaw.SetDeadline(time.Now().Add(2 * time.Minute))
		jumpConn, jumpChannels, jumpRequests, handshakeErr := ssh.NewClientConn(jumpRaw, jumpAddress, c.sshClientConfig(jumpInput, jumpAuths))
		if handshakeErr != nil {
			jumpRaw.Close()
			return ConnectionInfo{}, fmt.Errorf("跳板机 SSH 握手失败：%w", handshakeErr)
		}
		_ = jumpRaw.SetDeadline(time.Time{})
		proxyClient = ssh.NewClient(jumpConn, jumpChannels, jumpRequests)
		raw, err = proxyClient.Dial("tcp", address)
		if err != nil {
			proxyClient.Close()
			return ConnectionInfo{}, fmt.Errorf("通过跳板机连接 %s 失败：%w", address, err)
		}
	} else {
		raw, err = net.DialTimeout("tcp", address, 20*time.Second)
		if err != nil {
			return ConnectionInfo{}, err
		}
	}
	_ = raw.SetDeadline(time.Now().Add(2 * time.Minute)) // Allows time for the first-host confirmation dialog.
	config := c.sshClientConfig(input, auths)
	sc, ch, req, err := ssh.NewClientConn(raw, address, config)
	if err != nil {
		raw.Close()
		if proxyClient != nil {
			proxyClient.Close()
		}
		return ConnectionInfo{}, err
	}
	_ = raw.SetDeadline(time.Time{})
	client := ssh.NewClient(sc, ch, req)
	conn := &connection{client: client, proxy: proxyClient, done: make(chan struct{})}
	ok := false
	defer func() {
		if !ok {
			client.Close()
			if proxyClient != nil {
				proxyClient.Close()
			}
		}
	}()
	type probeOutcome struct {
		res commandResult
		err error
	}
	winCh := make(chan probeOutcome, 1)
	linuxCh := make(chan probeOutcome, 1)
	go func() {
		res, err := execCommand(client, windowsProbe)
		winCh <- probeOutcome{res, err}
	}()
	go func() {
		res, err := execCommand(client, supportProbe)
		linuxCh <- probeOutcome{res, err}
	}()
	linuxOut := <-linuxCh
	winOut := <-winCh
	info := ConnectionInfo{Platform: "linux", Host: input.Host, Backend: "none"}
	if linuxOut.err == nil && linuxOut.res.code == 0 {
		info.Backend = parseBackend(linuxOut.res.stdout)
	} else if winOut.err == nil && winOut.res.code == 0 && strings.Contains(winOut.res.stdout, "nohop-windows") {
		info.Platform = "windows"
		info.Backend = "conpty"
	} else if linuxOut.err != nil {
		return ConnectionInfo{}, linuxOut.err
	} else if winOut.err != nil {
		return ConnectionInfo{}, winOut.err
	}
	conn.info = info
	c.mu.Lock()
	c.conn = conn
	c.mu.Unlock()
	ok = true
	go c.monitor(conn)
	go c.keepalive(conn)
	return info, nil
}

func (c *Client) sshClientConfig(input ConnectInput, auths []ssh.AuthMethod) *ssh.ClientConfig {
	keyboard := ssh.KeyboardInteractive(func(_ string, instruction string, questions []string, echoes []bool) ([]string, error) {
		c.openURLs(instruction)
		answers := make([]string, len(questions))
		for i, question := range questions {
			c.openURLs(question)
			answer, err := c.credential("interactive", strings.TrimSpace(instruction+"\n"+question), i >= len(echoes) || !echoes[i])
			if err != nil {
				return nil, err
			}
			answers[i] = answer
		}
		return answers, nil
	})
	auths = append(auths, keyboard)
	return &ssh.ClientConfig{User: input.Username, Auth: auths, HostKeyCallback: c.hostKey, Timeout: 20 * time.Second, BannerCallback: func(message string) error { c.openURLs(message); return nil }}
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
	conn.closeResources("", nil)
	conn.closeSFTP()
	if conn.proxy != nil {
		_ = conn.proxy.Close()
	}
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
					conn.client.Close()
					return
				}
				if current, _ := c.current(); current != conn {
					return
				}
				c.emit(TerminalEvent{Type: "latency", LatencyMS: max(int64(1), elapsed.Round(time.Millisecond).Milliseconds())})
				nextProbe.Reset(10 * time.Second)
			case <-timer.C:
				conn.client.Close()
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
		conn.closeResources("", nil)
		conn.closeSFTP()
		_ = conn.client.Close()
		if conn.proxy != nil {
			_ = conn.proxy.Close()
		}
	}
	for _, f := range forwards {
		f.close()
	}
}
func (c *Client) Disconnect() { c.op.Lock(); defer c.op.Unlock(); c.disconnect() }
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

func execCommand(client *ssh.Client, cmd string) (commandResult, error) {
	session, err := client.NewSession()
	if err != nil {
		return commandResult{}, err
	}
	defer session.Close()
	var out, stderr bytes.Buffer
	session.Stdout = &out
	session.Stderr = &stderr
	timer := time.AfterFunc(30*time.Second, func() { session.Close() })
	defer timer.Stop()
	err = session.Run(cmd)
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
func (c *Client) ensureAgent(conn *connection) (string, bool, error) {
	conn.agentMu.Lock()
	defer conn.agentMu.Unlock()
	if conn.agentPath != "" {
		return conn.agentPath, conn.winCmd, nil
	}
	winCmd := false
	result, err := execConnectionCommand(conn, `if defined LOCALAPPDATA (echo %LOCALAPPDATA%\NohopCodex\nohop-agent.exe&if exist "%LOCALAPPDATA%\NohopCodex\nohop-agent.exe" (echo 1) else (echo 0))`)
	if err == nil && result.code == 0 && !strings.Contains(result.stdout, "%LOCALAPPDATA%") && strings.TrimSpace(result.stdout) != "" {
		winCmd = true
	} else {
		result, err = checked(execConnectionCommand(conn, psCommand(`$p=Join-Path $env:LOCALAPPDATA 'NohopCodex\nohop-agent.exe'; [Console]::Out.WriteLine($p); [Console]::Out.Write([int](Test-Path -LiteralPath $p))`)))
		if err != nil {
			return "", false, err
		}
	}
	parts := strings.SplitN(strings.ReplaceAll(strings.TrimSpace(result.stdout), "\r\n", "\n"), "\n", 2)
	if len(parts) != 2 || strings.TrimSpace(parts[0]) == "" || (parts[1] != "0" && parts[1] != "1") {
		return "", false, errors.New("无法确定 Windows 代理目录")
	}
	remote := strings.TrimSpace(parts[0])
	if parts[1] == "0" {
		if len(c.agentBinary) == 0 {
			return "", false, errors.New("缺少内嵌 Windows ConPTY 代理，请重新构建应用")
		}
		if winCmd {
			dir := remote[:max(0, strings.LastIndexAny(remote, `\/`))]
			if dir != "" {
				if _, err = checked(execConnectionCommand(conn, `if not exist "`+dir+`" mkdir "`+dir+`"`)); err != nil {
					return "", false, err
				}
			}
		} else if _, err = checked(execConnectionCommand(conn, psCommand("New-Item -ItemType Directory -Force -Path (Split-Path "+psQuote(remote)+") | Out-Null"))); err != nil {
			return "", false, err
		}
		ftp, err := sftp.NewClient(conn.client)
		if err != nil {
			return "", false, err
		}
		defer ftp.Close()
		path := strings.ReplaceAll(remote, `\`, "/")
		file, err := ftp.Create(path + ".upload")
		if err != nil {
			return "", false, err
		}
		_, copyErr := io.Copy(file, bytes.NewReader(c.agentBinary))
		closeErr := file.Close()
		if copyErr != nil {
			return "", false, copyErr
		}
		if closeErr != nil {
			return "", false, closeErr
		}
		if err = ftp.Rename(path+".upload", path); err != nil {
			return "", false, err
		}
	}
	// Every agent operation starts the daemon when needed; the following list or
	// attach command also verifies that the binary can run.
	conn.agentPath = remote
	conn.winCmd = winCmd
	return remote, winCmd, nil
}
func buildAgentCmd(path string, winCmd bool, args ...string) string {
	if winCmd {
		// All agent arguments under winCmd are safe ASCII flags/names or base64 (--cwd-b64).
		return `"` + path + `" ` + strings.Join(args, " ")
	}
	quoted := make([]string, len(args))
	for i, arg := range args {
		quoted[i] = psQuote(arg)
	}
	return psCommand("& " + psQuote(path) + " " + strings.Join(quoted, " "))
}
func (c *Client) agentCommand(conn *connection, args ...string) (commandResult, error) {
	path, winCmd, err := c.ensureAgent(conn)
	if err != nil {
		return commandResult{}, err
	}
	return checked(execConnectionCommand(conn, buildAgentCmd(path, winCmd, args...)))
}
func (c *Client) ListSessions() ([]PersistentSession, error) {
	conn, err := c.current()
	if err != nil {
		return nil, err
	}
	if conn.local && conn.info.Backend == "local" {
		return c.localConsoleSessions(), nil
	}
	if conn.info.Platform == "windows" {
		r, err := c.agentCommand(conn, "list")
		if err != nil {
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
	cmd := listCommand(conn.info.Backend)
	if cmd == "" {
		return []PersistentSession{}, nil
	}
	r, err := checked(execConnectionCommand(conn, cmd))
	if err != nil {
		return nil, err
	}
	return parseSessions(conn.info.Backend, r.stdout), nil
}
func (c *Client) OpenSession(input CreateSessionInput) (TerminalOpened, error) {
	conn, err := c.current()
	if err != nil {
		return TerminalOpened{}, err
	}
	if conn.local {
		return c.openLocalSession(conn, input)
	}
	name := normalizeName(input.Name)
	cols, rows := dimension(input.Cols, 120), dimension(input.Rows, 32)
	var cmd string
	if conn.info.Platform == "windows" {
		path, winCmd, e := c.ensureAgent(conn)
		if e != nil {
			return TerminalOpened{}, e
		}
		args := []string{"attach", "--name", name, "--cols", strconv.Itoa(cols), "--rows", strconv.Itoa(rows)}
		if cwd := strings.TrimSpace(input.Cwd); cwd != "" {
			if winCmd {
				args = append(args, "--cwd-b64", base64.StdEncoding.EncodeToString([]byte(cwd)))
			} else {
				args = append(args, "--cwd", cwd)
			}
		}
		cmd = buildAgentCmd(path, winCmd, args...)
	} else {
		cmd, err = attachCommand(conn.info.Backend, name, input.Cwd)
		if err != nil {
			return TerminalOpened{}, err
		}
	}
	session, err := conn.client.NewSession()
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
			t.ready = false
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
	c.mu.Unlock()
	if t != nil {
		conn, _ := c.current()
		t.writeMu.Lock()
		_ = t.leaveHistory(conn)
		t.writeMu.Unlock()
		t.close()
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
		if t.flushTimer != nil {
			t.flushTimer.Stop()
			t.flushTimer = nil
		}
		t.flushScheduled = false
		t.pending = nil
		t.ready = false
		t.mu.Unlock()
	}
}
