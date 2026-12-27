package sshclient

import (
	"bufio"
	"errors"
	"io"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

// One non-PTY controller per SSH connection. The request protocol only accepts
// a fixed verb, normalized tmux target and integer. Shell arithmetic only
// receives validated decimal arguments.
func scrollScript() string {
	return `while IFS=' ' read -r op name arg; do
  case "$name" in '') echo error; continue;; esac
  case "${arg#-}" in ''|*[!0-9]*) echo error; continue;; esac
  case "$op" in
    ping) echo pong; continue;;
    cancel) tmux send-keys -X -t "$name" cancel 2>/dev/null || :; echo done; continue;;
    get) tmux display-message -p -t "=$name:" '` + paneScrollFormat + `' || echo error; continue;;
    move) op_relative=1;;
    seek) op_relative=0;;
    *) echo error; continue;;
  esac
  (` + scrollCommandFor(`"=$name:"`, `$((op_relative * cur + arg))`) + `) || echo error
done`
}

type scrollChannel struct {
	mu          sync.Mutex
	session     *ssh.Session
	input       io.WriteCloser
	output      *bufio.Reader
	idle        *time.Timer
	retry       time.Time
	initialized bool
}

func (s *scrollChannel) resetLocked() {
	if s.idle != nil {
		s.idle.Stop()
		s.idle = nil
	}
	if s.session != nil {
		_ = s.session.Close()
		s.session, s.input, s.output = nil, nil, nil
	}
}

func (s *scrollChannel) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.resetLocked()
}

// On servers with a low MaxSessions, an idle scrolling channel should
// never take precedence over a new terminal.
func (s *scrollChannel) releaseIdle() bool {
	if !s.mu.TryLock() {
		return false
	}
	defer s.mu.Unlock()
	if s.session == nil {
		return false
	}
	s.resetLocked()
	return true
}

func (s *scrollChannel) open(client *ssh.Client) error {
	session, err := client.NewSession()
	if err != nil {
		return err
	}
	s.session = session
	input, err := session.StdinPipe()
	if err != nil {
		return err
	}
	output, err := session.StdoutPipe()
	if err != nil {
		return err
	}
	s.input = input
	s.output = bufio.NewReaderSize(output, 512)
	timer := time.AfterFunc(3*time.Second, func() { _ = session.Close() })
	defer timer.Stop()
	if err := session.Start("exec sh -c " + quoteSh(scrollScript())); err != nil {
		return err
	}
	go func() { _ = session.Wait() }()
	return nil
}

// The bool distinguishes rejected setup from a request with a lost reply.
// Never reissue a relative movement that might already have run.
func (s *scrollChannel) request(client *ssh.Client, op, name string, value int) (response string, sent bool, err error) {
	// Unusual existing names (e.g. spaces) use the shell-quoted one-off
	// command instead of the line-based protocol.
	if !sessionName.MatchString(name) && !(op == "cancel" && strings.HasPrefix(name, "%") && sessionName.MatchString(name[1:])) {
		return "", false, errors.New("会话名称需要单独的滚动命令")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if time.Now().Before(s.retry) || (s.session == nil && (op == "cancel" || (op == "get" && s.initialized))) {
		return "", false, errors.New("滚动通道暂不可用")
	}
	defer func() {
		if err != nil {
			s.resetLocked()
			s.retry = time.Now().Add(30 * time.Second)
		}
	}()
	if s.session == nil {
		s.initialized = true
		if err = s.open(client); err != nil {
			return "", false, err
		}
		if op != "get" {
			// Detect unsupported streaming stdin before sending a movement.
			if reply, _, e := s.exchange("ping . 0\n"); e != nil || reply != "pong" {
				return "", false, errors.New("服务器不支持滚动控制通道")
			}
		}
	}
	response, sent, err = s.exchange(op + " " + name + " " + strconv.Itoa(value) + "\n")
	if err != nil {
		return "", sent, err
	}
	if op == "cancel" {
		if response != "done" {
			return "", sent, errors.New("无法退出滚动模式")
		}
	} else if _, e := parsePaneScrollState(response); e != nil {
		return "", sent, e
	}
	if s.idle == nil || op != "get" {
		if s.idle != nil {
			s.idle.Stop()
		}
		var timer *time.Timer
		timer = time.AfterFunc(15*time.Second, func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.idle == timer {
				s.resetLocked()
			}
		})
		s.idle = timer
	}
	return response, true, nil
}

func (s *scrollChannel) exchange(line string) (string, bool, error) {
	// Closing an SSH session alone may still leave ReadSlice waiting for
	// a peer close. Release writeMu even if that acknowledgement is lost.
	type result struct {
		response string
		sent     bool
		err      error
	}
	input, output := s.input, s.output
	done := make(chan result, 1)
	go func() {
		n, err := io.WriteString(input, line)
		if err != nil {
			done <- result{sent: n == len(line), err: err}
			return
		}
		buf, err := output.ReadSlice('\n')
		done <- result{strings.TrimSpace(string(buf)), true, err}
	}()
	select {
	case r := <-done:
		return r.response, r.sent, r.err
	case <-time.After(3 * time.Second):
		return "", true, errors.New("滚动控制响应超时")
	}
}
