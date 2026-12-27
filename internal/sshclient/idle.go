package sshclient

import (
	"context"
	"errors"
	"fmt"
	"time"

	"golang.org/x/crypto/ssh"
)

const backgroundTimeout = 5 * time.Minute

// Visibility is reported by the workspace, including split panes and detached
// windows. Output, AI events and directory polling do not count as visits.
func (c *Client) SetTerminalBackground(id string, background bool, revision uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	conn, t := c.conn, c.terminals[id]
	if conn == nil || conn.local || (conn.info.Backend != "tmux" && conn.info.Backend != "screen") || t == nil || revision <= t.visibilityRevision {
		return
	}
	t.visibilityRevision = revision
	if !background {
		t.hiddenSince = time.Time{}
		t.stopIdle()
	} else if t.hiddenSince.IsZero() {
		t.hiddenSince = time.Now()
		c.scheduleIdle(conn, t, backgroundTimeout)
	}
}

// Protected by Client.mu. Check the timer identity even after Stop, since a
// previous callback can already be waiting for the lock when we switch back.
func (t *terminal) stopIdle() {
	if t.idle != nil {
		t.idle.Stop()
		t.idle = nil
	}
}

func (c *Client) scheduleIdle(conn *connection, t *terminal, delay time.Duration) {
	var timer *time.Timer
	timer = time.AfterFunc(delay, func() {
		c.mu.Lock()
		expired := timer
		c.mu.Unlock()
		c.parkBackground(conn, expired)
	})
	t.idle = timer
}

// Keep only the notification route. Resuming creates a fresh terminal ID so
// late input, acks and attachment tokens cannot target the new PTY.
func (c *Client) parkBackground(conn *connection, expired *time.Timer) bool {
	c.mu.Lock()
	if c.conn != conn {
		c.mu.Unlock()
		return false
	}
	var oldest *terminal
	for _, t := range c.terminals {
		if t.hiddenSince.IsZero() || (expired != nil && t.idle != expired) {
			continue
		}
		t.mu.Lock()
		ended := t.ended || t.closed
		t.mu.Unlock()
		if ended {
			t.stopIdle()
			t.hiddenSince = time.Time{}
			continue
		}
		if t.uploads > 0 || !t.writeMu.TryLock() {
			if expired != nil {
				c.scheduleIdle(conn, t, 10*time.Second)
			}
			continue
		}
		if oldest == nil || t.hiddenSince.Before(oldest.hiddenSince) {
			if oldest != nil {
				oldest.writeMu.Unlock()
			}
			oldest = t
		} else {
			t.writeMu.Unlock()
		}
	}
	if oldest == nil {
		c.mu.Unlock()
		return false
	}
	t := oldest
	t.stopIdle()
	t.mu.Lock()
	if t.ended || t.closed {
		t.hiddenSince = time.Time{}
		t.mu.Unlock()
		t.writeMu.Unlock()
		c.mu.Unlock()
		return false
	}
	t.closed = true // Suppress the normal exit event before releasing the lock.
	t.mu.Unlock()
	delete(c.terminals, t.id)
	if c.parked == nil {
		c.parked = make(map[string]string)
	}
	c.parked[t.id] = t.name
	c.mu.Unlock()
	t.close()
	t.writeMu.Unlock()
	c.emit(TerminalEvent{Type: "parked", TerminalID: t.id})
	return true
}

func (c *Client) pinUpload(id string) (*terminal, func()) {
	c.mu.Lock()
	defer c.mu.Unlock()
	t := c.terminals[id]
	if t == nil {
		return nil, func() {}
	}
	t.uploads++
	return t, func() {
		c.mu.Lock()
		t.uploads--
		c.mu.Unlock()
	}
}

func channelRejected(err error) bool {
	var rejected *ssh.OpenChannelError
	return errors.As(err, &rejected) && (rejected.Reason == ssh.ConnectionFailed || rejected.Reason == ssh.ResourceShortage)
}

// Only retry channel setup, never a command, transfer or relative scroll.
// Serialize recovery after rejection so concurrent requests can use a slot
// just freed by another request before detaching any more terminals.
func openChannel[T any](ctx context.Context, conn *connection, open func() (T, error)) (T, error) {
	var zero T
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	value, err := open()
	if !channelRejected(err) {
		return value, err
	}
	conn.recoveryMu.Lock()
	defer conn.recoveryMu.Unlock()
	for attempt := 0; attempt < 3; attempt++ {
		if err := ctx.Err(); err != nil {
			return zero, err
		}
		if attempt == 0 {
			if !conn.scroll.releaseIdle() {
				conn.releaseIdleSFTP()
			}
		} else if attempt == 1 && !conn.releaseIdleSFTP() && conn.parkIdle != nil {
			conn.parkIdle()
		}
		select {
		case <-ctx.Done():
			return zero, ctx.Err()
		case <-conn.done:
			return zero, errors.New("原连接已关闭")
		case <-time.After(time.Duration(attempt+1) * 80 * time.Millisecond):
		}
		value, err = open()
		if !channelRejected(err) {
			return value, err
		}
	}
	return zero, fmt.Errorf("服务器拒绝新建 SSH 通道，可能已达会话上限。请关闭部分标签或资源监控后重试。%w", err)
}

func (conn *connection) newSession(ctx context.Context) (*ssh.Session, error) {
	return openChannel(ctx, conn, conn.client.NewSession)
}

func (conn *connection) exec(ctx context.Context, cmd string) (commandResult, error) {
	session, err := conn.newSession(ctx)
	if err != nil {
		return commandResult{}, err
	}
	return runSessionCommand(ctx, session, cmd)
}
