package sshclient

import (
	"context"
	"errors"
	"net"
	"reflect"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func waitForGatewayClose(t *testing.T, done <-chan struct{}) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("SSH gateway remained connected")
	}
}

func TestProxyJumpChain(t *testing.T) {
	t.Setenv("SSH_AUTH_SOCK", "")
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	for _, mode := range []string{"success", "auth failure", "legacy single jump", "target disconnected"} {
		t.Run(mode, func(t *testing.T) {
			target := startSSH(t, nil)
			input := inputFor(target)
			first, firstClosed := startForwardServer(t)
			var expected = []string{first.String()}
			if mode == "legacy single jump" {
				input.ProxyJumpHost, input.ProxyJumpPort, input.ProxyJumpUser = first.IP.String(), first.Port, "alice"
			} else {
				second, secondClosed := startForwardServer(t)
				defer waitForGatewayClose(t, secondClosed)
				expected = append(expected, second.String())
				input.ProxyJumps = []SSHHost{
					{Host: first.IP.String(), Port: first.Port, User: "alice"},
					{Host: second.IP.String(), Port: second.Port, User: "bob"},
				}
			}
			expected = append(expected, target.listener.Addr().String())
			var checked []string
			c := New(func(TerminalEvent) {}, nil, func(host string, remote net.Addr, key ssh.PublicKey) error {
				checked = append(checked, host)
				return nil
			}, nil, nil)
			defer c.Disconnect()
			if mode == "auth failure" {
				input.Password = "wrong"
			}
			info, err := c.Connect(input)
			if !reflect.DeepEqual(checked, expected) {
				t.Fatalf("host key checks out of order: %v, want %v, error %v", checked, expected, err)
			}
			if mode == "auth failure" {
				if err == nil {
					t.Fatal("accepted bad target credential")
				}
			} else {
				if err != nil || info.Backend != "tmux" {
					t.Fatalf("connection: %#v %v", info, err)
				}
				conn, err := c.current()
				if err != nil || len(conn.fileRoute) != len(expected) {
					t.Fatalf("missing transfer route for %v: %v", expected, err)
				}
				for i, peer := range conn.fileRoute {
					if peer.address != expected[i] || peer.user == "" || peer.fingerprint == "" {
						t.Fatalf("wrong transfer route entry %d: %#v", i, peer)
					}
				}
				if _, err := c.ListSessions(); err != nil {
					t.Fatal(err)
				}
				if mode == "target disconnected" {
					target.mu.Lock()
					_ = target.connections[0].Close()
					target.mu.Unlock()
				} else {
					c.Disconnect()
				}
			}
			waitForGatewayClose(t, firstClosed)
		})
	}
}

func TestProxyJumpDisconnectWhileWaitingForBanner(t *testing.T) {
	t.Setenv("SSH_AUTH_SOCK", "")
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	gateway, closed := startForwardServer(t)
	stall, err := net.ListenTCP("tcp", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer stall.Close()
	_ = stall.SetDeadline(time.Now().Add(5 * time.Second))
	input := ConnectInput{Host: "127.0.0.1", Port: stall.Addr().(*net.TCPAddr).Port, Username: "test", AuthMethod: "password", Password: "unused", ProxyJumpHost: gateway.IP.String(), ProxyJumpPort: gateway.Port, ProxyJumpUser: "alice"}
	c := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	result := make(chan error, 1)
	go func() { _, err := c.Connect(input); result <- err }()
	raw, err := stall.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	_ = raw.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, err := raw.Read(make([]byte, 64)); err != nil {
		t.Fatal(err)
	}
	go c.Disconnect()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("cancellation: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("waiting for the target's banner prevented disconnect")
	}
	waitForGatewayClose(t, closed)
}
