package sshclient

import (
	"context"
	"errors"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

const transferIdle = 30 * time.Second

// The pool belongs to exactly one authenticated terminal transport. Each
// secondary connection is leased exclusively; an idle timer is its only owner
// between tasks. Pending handshakes also count towards the limit.
type transferPool struct {
	mu         sync.Mutex
	ctx        context.Context
	cancel     context.CancelFunc
	dial       func(context.Context) (*ssh.Client, error)
	clients    map[*ssh.Client]*time.Timer
	pending    int
	retryAfter time.Time
}

func (c *Client) connectTransport(ctx context.Context, conn *connection, input ConnectInput, report func(ConnectionProgress)) error {
	// Never keep passwords or passphrases for background transfers, or start
	// additional interactive logins / jump chains.
	if c.hostKey == nil || input.AuthMethod == "password" || input.Password != "" || input.Passphrase != "" ||
		len(input.ProxyJumps) != 0 || input.ProxyJumpHost != "" {
		return c.dialChain(ctx, conn, input, report)
	}
	var fingerprint string
	var once sync.Once
	prompted := false
	primary := NewWithAuth(nil, nil, func(ctx context.Context, host string, addr net.Addr, key ssh.PublicKey) error {
		if err := c.hostKey(ctx, host, addr, key); err != nil {
			return err
		}
		once.Do(func() { fingerprint = ssh.FingerprintSHA256(key) })
		return nil
	}, func(ctx context.Context, kind, prompt string, secret bool) (string, error) {
		prompted = true
		return c.credential(ctx, kind, prompt, secret)
	}, func(url string) {
		prompted = true
		c.openURL(url)
	})
	if err := primary.dialChain(ctx, conn, input, report); err != nil {
		return err
	}
	if prompted || fingerprint == "" {
		return nil
	}
	endpoint := conn.client.RemoteAddr().String()
	// The extra handshake must match both the actual peer and the key
	// approved on the primary transport, before offering authentication.
	pool := &transferPool{clients: make(map[*ssh.Client]*time.Timer)}
	pool.ctx, pool.cancel = context.WithCancel(context.Background())
	pool.dial = func(ctx context.Context) (*ssh.Client, error) {
		worker := NewWithAuth(nil, nil, func(_ context.Context, _ string, remote net.Addr, key ssh.PublicKey) error {
			if remote.String() != endpoint || ssh.FingerprintSHA256(key) != fingerprint {
				return errors.New("传输连接的主机身份已变化")
			}
			return nil
		}, nil, nil)
		return worker.dialSSH(ctx, &connection{}, input, nil)
	}
	conn.pool = pool
	return nil
}

func (p *transferPool) close() {
	if p == nil {
		return
	}
	p.cancel()
	p.mu.Lock()
	clients := p.clients
	p.clients = nil
	p.mu.Unlock()
	for client, timer := range clients {
		if timer != nil {
			timer.Stop()
		}
		_ = client.Close()
	}
}

func (p *transferPool) take(ctx context.Context, limit int) *ssh.Client {
	if p == nil || limit == 0 || ctx.Err() != nil {
		return nil
	}
	p.mu.Lock()
	if p.ctx.Err() != nil {
		p.mu.Unlock()
		return nil
	}
	active := p.pending
	var idle *ssh.Client
	for client, timer := range p.clients {
		if timer == nil {
			active++
		} else {
			idle = client
		}
	}
	if active >= limit {
		p.mu.Unlock()
		return nil
	}
	if idle != nil {
		p.clients[idle].Stop()
		p.clients[idle] = nil
		p.mu.Unlock()
		return idle
	}
	if time.Now().Before(p.retryAfter) {
		p.mu.Unlock()
		return nil
	}
	p.pending++
	p.mu.Unlock()
	dialCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	stop := context.AfterFunc(p.ctx, cancel)
	client, err := p.dial(dialCtx)
	stop()
	cancel()
	p.mu.Lock()
	p.pending--
	if err != nil {
		if ctx.Err() == nil {
			p.retryAfter = time.Now().Add(time.Minute)
		}
		p.mu.Unlock()
		return nil
	}
	if p.ctx.Err() != nil || ctx.Err() != nil {
		p.mu.Unlock()
		_ = client.Close()
		return nil
	}
	p.clients[client] = nil
	p.mu.Unlock()
	return client
}

func (p *transferPool) put(client *ssh.Client, healthy bool) {
	p.mu.Lock()
	if p.clients == nil {
		p.mu.Unlock()
		return
	}
	if !healthy {
		delete(p.clients, client)
		p.mu.Unlock()
		_ = client.Close()
		return
	}
	var timer *time.Timer
	timer = time.AfterFunc(transferIdle, func() {
		p.mu.Lock()
		if p.clients[client] != timer {
			p.mu.Unlock()
			return
		}
		delete(p.clients, client)
		p.mu.Unlock()
		_ = client.Close()
	})
	p.clients[client] = timer
	p.mu.Unlock()
}

func transferLimit(mode string) int {
	switch mode {
	case "interactive":
		return 1
	case "", "auto":
		return 4
	case "throughput":
		return 8
	}
	if suffix, ok := strings.CutPrefix(mode, "custom:"); ok {
		n, err := strconv.Atoi(suffix)
		if err == nil && n >= 1 && n <= 16 && strconv.Itoa(n) == suffix {
			return n
		}
	}
	return 0
}

func (p *transferPolicy) parallelism() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.mode == "interactive" || ((p.mode == "" || p.mode == "auto") && time.Since(p.lastInput) < 3*time.Second) {
		return 1
	}
	return transferLimit(p.mode)
}

// A task always owns a separate SFTP subsystem, even when SSH pooling
// is unavailable. Optional stripes never consume extra terminal sessions.
type transferChannel struct {
	*sftp.Client
	close func()
}

func (conn *connection) transferChannel(ctx context.Context, extra bool) (*transferChannel, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	limit := conn.policy.parallelism()
	if limit > 1 {
		if client := conn.pool.take(ctx, limit); client != nil {
			// A stale idle peer may accept the TCP write but never reply.
			deadline, cancel := context.WithTimeout(ctx, 10*time.Second)
			abort := context.AfterFunc(deadline, func() { _ = client.Close() })
			ftp, err := sftp.NewClient(client, sftp.UseConcurrentWrites(true))
			ok := abort()
			cancel()
			if err == nil && ok {
				stop := context.AfterFunc(ctx, func() { _ = client.Close() })
				return &transferChannel{ftp, func() {
					err := ftp.Close()
					conn.pool.put(client, stop() && err == nil)
				}}, nil
			}
			conn.pool.put(client, false)
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if extra {
		return nil, nil
	}
	// Reserve session capacity on shared transports for terminals, directory
	// listings and other interactive SSH operations.
	if conn.transferSlots == nil {
		return conn.primaryChannel(ctx)
	}
	select {
	case conn.transferSlots <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-conn.done:
		return nil, errors.New("连接已断开")
	}
	channel, err := conn.primaryChannel(ctx)
	if err != nil {
		<-conn.transferSlots
		return nil, err
	}
	release := channel.close
	channel.close = func() { release(); <-conn.transferSlots }
	return channel, nil
}

func (conn *connection) primaryChannel(ctx context.Context) (*transferChannel, error) {
	ftp, _, err := conn.fileClient()
	if err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, func() { _ = ftp.Close() })
	return &transferChannel{ftp, func() { stop(); _ = ftp.Close() }}, nil
}
