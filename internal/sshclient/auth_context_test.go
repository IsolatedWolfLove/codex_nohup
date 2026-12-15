package sshclient

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestDisconnectCancelsAuthPrompt(t *testing.T) {
	for _, phase := range []string{"hostkey", "password", "passphrase"} {
		t.Run(phase, func(t *testing.T) {
			var input ConnectInput
			if phase == "passphrase" {
				path := filepath.Join(authTestHome(t), "encrypted")
				writeAuthKey(t, path, "phrase")
				input = ConnectInput{Host: "127.0.0.1", Username: "test", AuthMethod: "privateKey", PrivateKeyPath: path}
			} else {
				input = inputFor(startSSH(t, nil))
				input.Password = ""
			}
			entered := make(chan string, 1)
			prompt := func(ctx context.Context, kind, _ string, _ bool) (string, error) {
				if _, ok := ctx.Deadline(); !ok {
					t.Error("prompt has no handshake deadline")
				}
				entered <- kind
				<-ctx.Done()
				return "", ctx.Err()
			}
			verify := func(ctx context.Context, _ string, _ net.Addr, _ ssh.PublicKey) error {
				if phase != "hostkey" {
					return nil
				}
				_, err := prompt(ctx, "hostkey", "", false)
				return err
			}
			client := NewWithAuth(func(TerminalEvent) {}, nil, verify, prompt, nil)
			result := make(chan error, 1)
			go func() { _, err := client.Connect(input); result <- err }()
			select {
			case kind := <-entered:
				if kind != phase {
					t.Errorf("got %s, want %s", kind, phase)
				}
			case err := <-result:
				t.Fatalf("connection ended before prompt: %v", err)
			case <-time.After(3 * time.Second):
				t.Fatal("prompt did not appear")
			}
			go client.Disconnect()
			select {
			case err := <-result:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("cancellation: %v", err)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("disconnect did not cancel prompt")
			}
		})
	}
}

func TestInteractiveAuthUsesHandshakeContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	client := NewWithAuth(nil, nil, nil, func(promptCtx context.Context, kind, prompt string, secret bool) (string, error) {
		if promptCtx != ctx || kind != "interactive" || prompt != "Verify\nCode" || !secret {
			t.Fatal("incorrect keyboard-interactive prompt")
		}
		return "123", promptCtx.Err()
	}, nil)
	config := client.sshClientConfig(ctx, ConnectInput{}, nil)
	challenge := config.Auth[0].(ssh.KeyboardInteractiveChallenge)
	answers, err := challenge("", "Verify", []string{"Code"}, []bool{false})
	if err != nil || len(answers) != 1 || answers[0] != "123" {
		t.Fatal(answers, err)
	}
	cancel()
	if _, err := challenge("", "Verify", []string{"Code"}, []bool{false}); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestHostKeyRecheckedAfterPrompt(t *testing.T) {
	for _, changed := range []bool{false, true} {
		path := filepath.Join(t.TempDir(), "known_hosts")
		address := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 2222}
		key := signer(t).PublicKey()
		other := key
		if changed {
			other = signer(t).PublicKey()
		}
		waiting, resume := make(chan struct{}), make(chan struct{})
		blocked := HostKeyCallback(path, func(string, string) bool {
			close(waiting)
			<-resume
			return true
		})
		first, second := make(chan error, 1), make(chan error, 1)
		go func() { first <- blocked(address.String(), address, key) }()
		select {
		case <-waiting:
		case err := <-first:
			t.Fatalf("expected a first-use trust prompt, got %v", err)
		case <-time.After(3 * time.Second):
			close(resume)
			t.Fatal("first-use trust prompt did not appear")
		}
		concurrent := HostKeyCallback(path, func(string, string) bool { return true })
		go func() { second <- concurrent(address.String(), address, other) }()
		select {
		case err := <-second:
			close(resume)
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(3 * time.Second):
			close(resume)
			t.Fatal("a pending trust prompt blocked another connection")
		}
		if err := <-first; (err != nil) != changed {
			t.Fatalf("key changed=%v, recheck error=%v", changed, err)
		}
		if data, err := os.ReadFile(path); err != nil || strings.Count(string(data), "\n") != 1 {
			t.Fatalf("duplicate host key or write error: %q %v", data, err)
		}
	}
}
