package sshclient

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

// Close the outer transport first: a nested SSH channel's Close can itself
// wait on a write to the parent if the physical link is no longer responsive.
func (conn *connection) closeTransport() {
	conn.closeOnce.Do(func() {
		conn.pool.close()
		for _, proxy := range conn.proxies {
			_ = proxy.Close()
		}
		if conn.client != nil {
			_ = conn.client.Close()
		}
	})
}

func (c *Client) dialChain(ctx context.Context, conn *connection, input ConnectInput, report func(ConnectionProgress)) error {
	jumps := input.ProxyJumps
	if len(jumps) == 0 && input.ProxyJumpHost != "" {
		jumps = []SSHHost{{
			Host: input.ProxyJumpHost, Port: input.ProxyJumpPort, User: input.ProxyJumpUser,
			Identity: input.ProxyJumpKey, Identities: input.ProxyJumpKeys,
		}}
	}
	if len(jumps) > 0 {
		conn.fileRoute = make([]filePeer, 0, len(jumps)+1)
	}
	id, total := input.ConnectionID, len(jumps)
	forHop := func(hop int) func(string) {
		return func(phase string) {
			report(ConnectionProgress{ConnectionID: id, Phase: phase, Hop: hop, Jumps: total})
		}
	}
	for i, jump := range jumps {
		hop := ConnectInput{Host: jump.Host, Port: jump.Port, Username: jump.User, AuthMethod: "auto", PrivateKeyPath: jump.Identity, PrivateKeyPaths: jump.Identities}
		if hop.Port == 0 {
			hop.Port = 22
		}
		if strings.TrimSpace(hop.Host) == "" || strings.TrimSpace(hop.Username) == "" || hop.Port < 1 || hop.Port > 65535 {
			return fmt.Errorf("第 %d 台跳板机的地址、用户名或端口无效", i+1)
		}
		proxy, err := c.dialSSH(ctx, conn, hop, forHop(i+1))
		if err != nil {
			return fmt.Errorf("第 %d 台跳板机 %s 连接失败：%w", i+1, hop.Host, err)
		}
		conn.proxies = append(conn.proxies, proxy)
	}
	client, err := c.dialSSH(ctx, conn, input, forHop(0))
	if err != nil {
		return fmt.Errorf("连接目标服务器 %s 失败：%w", input.Host, err)
	}
	conn.client = client
	return nil
}

func (c *Client) dialSSH(ctx context.Context, conn *connection, input ConnectInput, progress func(string)) (*ssh.Client, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if progress == nil {
		progress = func(string) {}
	}
	progress("prepare")
	// Include passphrases requested before dialing as well as all SSH callbacks.
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	var auths []ssh.AuthMethod
	switch input.AuthMethod {
	case "password":
		if input.Password != "" {
			auths = append(auths, ssh.Password(input.Password))
		} else {
			auths = append(auths, ssh.PasswordCallback(func() (string, error) {
				return c.credential(ctx, "password", fmt.Sprintf("请输入 %s@%s 的密码", input.Username, input.Host), true)
			}))
		}
	case "privateKey":
		keyPath := expandUserPath(input.PrivateKeyPath)
		data, err := os.ReadFile(keyPath)
		if err != nil {
			return nil, err
		}
		var signer ssh.Signer
		if input.Passphrase != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase(data, []byte(input.Passphrase))
		} else {
			signer, err = ssh.ParsePrivateKey(data)
			var encrypted *ssh.PassphraseMissingError
			if errors.As(err, &encrypted) {
				pass, promptErr := c.credential(ctx, "passphrase", "请输入私钥口令："+keyPath, true)
				if promptErr != nil {
					return nil, promptErr
				}
				signer, err = ssh.ParsePrivateKeyWithPassphrase(data, []byte(pass))
			}
		}
		if err != nil {
			return nil, err
		}
		auths = append(auths, ssh.PublicKeys(signer))
	case "agent":
		socket, err := dialAgent()
		if err != nil {
			return nil, err
		}
		defer socket.Close()
		stop := context.AfterFunc(ctx, func() { _ = socket.Close() })
		defer stop()
		_ = socket.SetDeadline(time.Now().Add(30 * time.Second))
		signers, err := agent.NewClient(socket).Signers()
		if err != nil {
			return nil, err
		}
		if len(signers) == 0 {
			return nil, errors.New("SSH Agent 中没有可用密钥")
		}
		// After enumeration the handshake context bounds interactive signing.
		_ = socket.SetDeadline(time.Time{})
		auths = append(auths, ssh.PublicKeys(signers...))
	case "auto":
		methods, cleanups, err := c.autoAuthMethods(ctx, input)
		for _, cleanup := range cleanups {
			defer cleanup()
		}
		if err != nil {
			return nil, err
		}
		auths = append(auths, methods...)
	default:
		return nil, errors.New("不支持的认证方式")
	}
	if c.hostKey == nil {
		return nil, errors.New("缺少主机密钥校验器")
	}
	address := net.JoinHostPort(input.Host, strconv.Itoa(input.Port))
	progress("dial")
	dialCtx, cancelDial := context.WithTimeout(ctx, 20*time.Second)
	var raw net.Conn
	var err error
	if len(conn.proxies) == 0 {
		raw, err = (&net.Dialer{}).DialContext(dialCtx, "tcp", address)
	} else {
		raw, err = conn.proxies[len(conn.proxies)-1].DialContext(dialCtx, "tcp", address)
	}
	cancelDial()
	if err != nil {
		return nil, fmt.Errorf("拨号 %s 失败：%w", address, err)
	}

	// SSH channel connections do not implement SetDeadline. Closing the
	// outer transport interrupts even a nested handshake waiting on a banner.
	var transport io.Closer = raw
	if len(conn.proxies) > 0 {
		transport = conn.proxies[0]
	}
	stop := context.AfterFunc(ctx, func() { _ = transport.Close() })
	config := c.sshClientConfig(ctx, input, auths)
	if conn.fileRoute != nil {
		conn.recordFilePeer(config)
	}
	// Only the initial exchange advances the UI. Later rekeys must still
	// invoke the original verifier, including any file-route checks.
	verify := config.HostKeyCallback
	var first sync.Once
	config.HostKeyCallback = func(host string, remote net.Addr, key ssh.PublicKey) error {
		initial := false
		first.Do(func() {
			initial = true
			progress("verify")
		})
		if err := verify(host, remote, key); err != nil {
			return err
		}
		if initial {
			progress("auth")
		}
		return nil
	}
	progress("handshake")
	sc, ch, req, err := ssh.NewClientConn(raw, address, config)
	stop()
	if ctx.Err() != nil {
		_ = transport.Close()
		return nil, fmt.Errorf("SSH 握手 %s 中断：%w", address, ctx.Err())
	}
	if err != nil {
		return nil, fmt.Errorf("SSH 握手 %s 失败：%w", address, err)
	}
	return ssh.NewClient(sc, ch, req), nil
}

type filePeer struct {
	address, user, fingerprint string
}

// SSH calls the verifier with the actual dial address, including its port.
// Rekeying must still verify the host, but must not append another hop.
func (conn *connection) recordFilePeer(config *ssh.ClientConfig) {
	verify, user := config.HostKeyCallback, config.User
	var once sync.Once
	config.HostKeyCallback = func(address string, remote net.Addr, key ssh.PublicKey) error {
		if err := verify(address, remote, key); err != nil {
			return err
		}
		once.Do(func() {
			conn.fileRoute = append(conn.fileRoute, filePeer{address, user, ssh.FingerprintSHA256(key)})
		})
		return nil
	}
}
