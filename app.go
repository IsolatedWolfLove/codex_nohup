package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"nohop-codex/internal/sshclient"

	"github.com/google/uuid"
	"golang.org/x/crypto/ssh"
)

type App struct {
	ctx          context.Context
	clientsMu    sync.Mutex
	clients      map[string]*sshclient.Client
	credentialMu sync.Mutex
	credentials  map[string]chan credentialResponse
	downloadsMu  sync.Mutex
	downloads    map[string]context.CancelFunc
	attachments  sync.Map // native selection ID -> *terminalAttachment
}
type credentialResponse struct {
	value     string
	cancelled bool
}
type credentialRequest struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"`
	Prompt string `json:"prompt"`
	Secret bool   `json:"secret"`
}

func newApp() *App { return &App{} }
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	a.credentials = map[string]chan credentialResponse{}
	a.clients = map[string]*sshclient.Client{}
}
func (a *App) newClient(id string) *sshclient.Client {
	return sshclient.NewWithAuth(func(event sshclient.TerminalEvent) {
		event.ConnectionID = id
		if event.TerminalID != "" {
			event.TerminalID = id + ":" + event.TerminalID
		}
		if event.Type == "exit" && event.TerminalID != "" {
			a.clearAttachments(event.TerminalID)
		}
		a.emit("terminal:event", event)
	}, windowsAgent,
		func(ctx context.Context, host string, remoteAddr net.Addr, key ssh.PublicKey) error {
			base, err := os.UserConfigDir()
			if err != nil {
				return err
			}
			return sshclient.HostKeyCallback(filepath.Join(base, "NohopCodex", "known_hosts"), func(host, fingerprint string) bool {
				_, err := a.requestCredential(ctx, "hostkey", fmt.Sprintf("服务器：%s\n主机密钥指纹：%s\n\n确认信任此服务器并保存密钥？", host, fingerprint), false)
				return err == nil
			})(host, remoteAddr, key)
		}, a.requestCredential, func(url string) { a.openURL(url); a.emit("auth:url", url) })
}
func (a *App) requestCredential(ctx context.Context, kind, prompt string, secret bool) (string, error) {
	req := credentialRequest{ID: uuid.NewString(), Kind: kind, Prompt: prompt, Secret: secret}
	return a.awaitCredential(ctx, req, a.emit)
}

func (a *App) awaitCredential(ctx context.Context, req credentialRequest, emit func(string, any)) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	ch := make(chan credentialResponse, 1)
	a.credentialMu.Lock()
	a.credentials[req.ID] = ch
	a.credentialMu.Unlock()
	defer func() {
		a.credentialMu.Lock()
		delete(a.credentials, req.ID)
		a.credentialMu.Unlock()
	}()
	emit("credential:request", req)
	var response credentialResponse
	select {
	case response = <-ch:
	case <-ctx.Done():
	case <-a.ctx.Done():
	}
	if err := ctx.Err(); err != nil {
		emit("credential:cancel", req.ID)
		return "", err
	}
	if err := a.ctx.Err(); err != nil {
		return "", err
	}
	if response.cancelled {
		return "", errors.New("已取消认证")
	}
	return response.value, nil
}
func (a *App) SubmitCredential(id, value string, cancelled bool) {
	a.credentialMu.Lock()
	ch := a.credentials[id]
	a.credentialMu.Unlock()
	if ch != nil {
		select {
		case ch <- credentialResponse{value, cancelled}:
		default:
		}
	}
}
func (a *App) shutdown(context.Context) {
	a.downloadsMu.Lock()
	for _, cancel := range a.downloads {
		cancel()
	}
	a.downloadsMu.Unlock()
	a.clearAttachments("")
	a.clientsMu.Lock()
	clients := a.clients
	a.clients = map[string]*sshclient.Client{}
	a.clientsMu.Unlock()
	for _, c := range clients {
		c.Disconnect()
	}
}
func (a *App) Connect(input sshclient.ConnectInput) (sshclient.ConnectionInfo, error) {
	if input.Alias != "" && !input.Local {
		cfg, err := a.loadSSHConfig()
		if err != nil {
			return sshclient.ConnectionInfo{}, fmt.Errorf("SSH 配置读取失败：%w", err)
		}
		// Only saved hosts carry an alias. Never resolve a missing entry as
		// a literal DNS destination when restoring sessions and forwards.
		if !slices.ContainsFunc(cfg.aliases, func(name string) bool { return strings.EqualFold(name, input.Alias) }) {
			return sshclient.ConnectionInfo{}, fmt.Errorf("SSH 配置中找不到主机 %q，请检查 Host 和 Include 后重试", input.Alias)
		}
		host, err := cfg.resolve(input.Alias)
		if err != nil {
			return sshclient.ConnectionInfo{}, fmt.Errorf("SSH 配置错误：%w", err)
		}
		input.Host, input.Port, input.Username = host.Host, host.Port, host.User
		input.PrivateKeyPath, input.AuthMethod = host.Identity, "auto"
		input.PrivateKeyPaths = host.Identities
		input.ProxyJumps, err = cfg.proxyJumps(input.Alias, host.ProxyJump)
		if err != nil {
			return sshclient.ConnectionInfo{}, fmt.Errorf("SSH 配置错误：%w", err)
		}
		if strings.EqualFold(host.ProxyJump, "none") {
			input.ProxyJumpHost = ""
		}
	}
	id := input.ConnectionID
	if id == "" || strings.Contains(id, ":") {
		return sshclient.ConnectionInfo{}, errors.New("无效连接 ID")
	}
	a.clientsMu.Lock()
	c := a.clients[id]
	if c == nil {
		c = a.newClient(id)
		a.clients[id] = c
	}
	a.clientsMu.Unlock()
	info, err := c.ConnectWithProgress(input, func(progress sshclient.ConnectionProgress) {
		a.emit("connection:progress", progress)
	})
	info.ConnectionID = id
	return info, err
}
func (a *App) client(id string) (*sshclient.Client, error) {
	a.clientsMu.Lock()
	defer a.clientsMu.Unlock()
	c := a.clients[id]
	if c == nil {
		return nil, errors.New("连接不存在")
	}
	return c, nil
}
func (a *App) terminalClient(id string) (*sshclient.Client, string, error) {
	connectionID, terminalID, ok := strings.Cut(id, ":")
	if !ok {
		return nil, "", errors.New("无效终端 ID")
	}
	c, err := a.client(connectionID)
	return c, terminalID, err
}
func (a *App) Disconnect(id string) {
	if c, err := a.client(id); err == nil {
		c.Disconnect()
	}
}
func (a *App) ListSessions(id string) ([]sshclient.PersistentSession, error) {
	c, err := a.client(id)
	if err != nil {
		return nil, err
	}
	return c.ListSessions()
}
func (a *App) OpenSession(input sshclient.CreateSessionInput) (sshclient.TerminalOpened, error) {
	c, err := a.client(input.ConnectionID)
	if err != nil {
		return sshclient.TerminalOpened{}, err
	}
	opened, err := c.OpenSession(input)
	if err == nil {
		opened.TerminalID = input.ConnectionID + ":" + opened.TerminalID
	}
	return opened, err
}
func (a *App) KillSession(connectionID, name string) error {
	c, err := a.client(connectionID)
	if err != nil {
		return err
	}
	return c.KillSession(name)
}
func (a *App) WriteTerminal(id, data string) error {
	c, tid, err := a.terminalClient(id)
	if err != nil {
		return err
	}
	return c.WriteTerminal(tid, data)
}
func (a *App) ReadyTerminalView(id, view string) {
	if c, tid, err := a.terminalClient(id); err == nil {
		c.ReadyTerminalView(tid, view)
	}
}

func (a *App) AckTerminal(id, view string, through uint64) {
	if c, tid, err := a.terminalClient(id); err == nil {
		c.AckTerminal(tid, view, through)
	}
}

func (a *App) ReadyTerminal(id string) {
	if c, tid, err := a.terminalClient(id); err == nil {
		c.ReadyTerminal(tid)
	}
}
func (a *App) ResizeTerminal(id string, cols, rows int) error {
	c, tid, err := a.terminalClient(id)
	if err != nil {
		return err
	}
	return c.ResizeTerminal(tid, cols, rows)
}
func (a *App) CloseTerminal(id string) {
	if c, tid, err := a.terminalClient(id); err == nil {
		c.CloseTerminal(tid)
		a.clearAttachments(id)
	}
}
func (a *App) GetTerminalScrollState(id string) (sshclient.TerminalScrollState, error) {
	c, tid, err := a.terminalClient(id)
	if err != nil {
		return sshclient.TerminalScrollState{}, err
	}
	return c.GetTerminalScrollState(tid)
}

func (a *App) TerminalSnapshot(id string, joinWrapped bool) (string, error) {
	c, tid, err := a.terminalClient(id)
	if err != nil {
		return "", err
	}
	return c.TerminalSnapshot(tid, joinWrapped)
}

func (a *App) ConfigureAI(id, action, tool, session string) ([]sshclient.AIIntegration, error) {
	c, err := a.client(id)
	if err != nil {
		return nil, err
	}
	return c.ConfigureAI(action, tool, session)
}

func (a *App) ScrollTerminal(id string, value int, relative bool) (sshclient.TerminalScrollState, error) {
	c, tid, err := a.terminalClient(id)
	if err != nil {
		return sshclient.TerminalScrollState{}, err
	}
	return c.ScrollTerminal(tid, value, relative)
}
func (a *App) UploadImage(id, data string) (string, error) {
	c, tid, err := a.terminalClient(id)
	if err != nil {
		return "", err
	}
	return c.UploadTerminalImage(context.Background(), tid, data, nil)
}

func (a *App) UploadImageTask(id, data, requestID string) (string, error) {
	ctx, finish, err := a.beginFileOperation(requestID)
	if err != nil {
		return "", err
	}
	defer finish()
	c, tid, err := a.terminalClient(id)
	if err != nil {
		return "", err
	}
	return c.UploadTerminalImage(ctx, tid, data, a.attachmentProgress(requestID))
}

func (a *App) attachmentProgress(requestID string) func(int64, int64, float64) {
	return func(done, total int64, speed float64) {
		a.emit("download:progress", map[string]any{"requestId": requestID, "stage": "uploading", "transferred": done, "total": total, "bytesPerSecond": speed})
	}
}

func (a *App) SetTransferMode(id, mode string) error {
	c, err := a.client(id)
	if err != nil {
		return err
	}
	return c.SetTransferMode(mode)
}

func (a *App) ResolveHome(id string) (string, error) {
	c, err := a.client(id)
	if err != nil {
		return "", err
	}
	return c.ResolveHome(context.Background())
}

func (a *App) ListFilesTask(id, dir, requestID string) (sshclient.RemoteDirectory, error) {
	ctx, finish, err := a.beginFileOperation(requestID)
	if err != nil {
		return sshclient.RemoteDirectory{}, err
	}
	defer finish()
	c, err := a.client(id)
	if err != nil {
		return sshclient.RemoteDirectory{}, err
	}
	return c.ListFilesContext(ctx, dir)
}

func (a *App) ListFiles(id, dir string) (sshclient.RemoteDirectory, error) {
	c, err := a.client(id)
	if err != nil {
		return sshclient.RemoteDirectory{}, err
	}
	return c.ListFiles(dir)
}

func (a *App) TerminalDirectory(id string) (string, error) {
	c, tid, err := a.terminalClient(id)
	if err != nil {
		return "", err
	}
	return c.TerminalDirectory(tid)
}

func (a *App) FileMetadata(id, remote string) (sshclient.RemoteFile, error) {
	c, err := a.client(id)
	if err != nil {
		return sshclient.RemoteFile{}, err
	}
	return c.FileMetadata(a.ctx, remote)
}

func (a *App) SaveTextFile(id, remote, version, text string) (string, error) {
	c, err := a.client(id)
	if err != nil {
		return "", err
	}
	return c.SaveTextFile(a.ctx, remote, version, text)
}

func (a *App) DownloadFile(id, remote, requestID string) (string, error) {
	return a.download(id, remote, requestID, false)
}

func (a *App) ListPortForwards(id string) ([]sshclient.PortForward, error) {
	c, err := a.client(id)
	if err != nil {
		return nil, err
	}
	return c.ListPortForwards(), nil
}

func (a *App) SampleResources(id, key string) (sshclient.ResourceSample, error) {
	c, err := a.client(id)
	if err != nil {
		return sshclient.ResourceSample{}, err
	}
	return c.SampleResources(key)
}

func (a *App) StopResources(id, key string) {
	if c, err := a.client(id); err == nil {
		c.StopResources(key)
	}
}
func (a *App) StartPortForward(id string, input sshclient.PortForwardInput) (sshclient.PortForward, error) {
	c, err := a.client(id)
	if err != nil {
		return sshclient.PortForward{}, err
	}
	return c.StartPortForward(input)
}
func (a *App) StopPortForward(connectionID, id string) error {
	c, err := a.client(connectionID)
	if err != nil {
		return err
	}
	return c.StopPortForward(id)
}
