package sshclient

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

type meteredChannel struct {
	ssh.Channel
	sent, received atomic.Int64
}

func (m *meteredChannel) Write(p []byte) (int, error) {
	n, err := m.Channel.Write(p)
	m.sent.Add(int64(n))
	return n, err
}
func (m *meteredChannel) Read(p []byte) (int, error) {
	n, err := m.Channel.Read(p)
	m.received.Add(int64(n))
	return n, err
}

// A real loopback SSH/SFTP server: count physical connections separately
// from subsystem channels and verify that bulk data crossed multiple sockets.
func pooledSFTP(t *testing.T, rotate bool) (*Client, *atomic.Int32, chan *meteredChannel) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX SFTP fixture")
	}
	keyPath := filepath.Join(t.TempDir(), "test-key")
	userKey := writeAuthKey(t, keyPath, "").PublicKey()
	hostKey, otherKey := signer(t), signer(t)
	listener, err := net.ListenTCP("tcp", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	meters := make(chan *meteredChannel, 32)
	count := new(atomic.Int32)
	var wg sync.WaitGroup
	wg.Go(func() {
		for {
			raw, err := listener.Accept()
			if err != nil {
				return
			}
			order := count.Add(1)
			wg.Go(func() {
				defer raw.Close()
				config := &ssh.ServerConfig{PublicKeyCallback: func(_ ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
					if !bytes.Equal(key.Marshal(), userKey.Marshal()) {
						return nil, errors.New("wrong test key")
					}
					return nil, nil
				}}
				if rotate && order > 1 {
					config.AddHostKey(otherKey)
				} else {
					config.AddHostKey(hostKey)
				}
				server, channels, requests, err := ssh.NewServerConn(raw, config)
				if err != nil {
					return
				}
				defer server.Close()
				go ssh.DiscardRequests(requests)
				for incoming := range channels {
					ch, reqs, err := incoming.Accept()
					if err != nil {
						return
					}
					wg.Go(func() {
						defer ch.Close()
						for r := range reqs {
							if r.Type != "subsystem" {
								r.Reply(false, nil)
								continue
							}
							r.Reply(true, nil)
							meter := &meteredChannel{Channel: ch}
							meters <- meter
							s, err := sftp.NewServer(meter)
							if err != nil {
								return
							}
							defer s.Close()
							_ = s.Serve()
							return
						}
					})
				}
			})
		}
	})
	c := New(func(TerminalEvent) {}, nil, ssh.FixedHostKey(hostKey.PublicKey()), nil, nil)
	t.Cleanup(func() { listener.Close(); c.Disconnect(); wg.Wait() })
	c.conn = &connection{info: ConnectionInfo{Platform: "linux", Host: "127.0.0.1"}, done: make(chan struct{})}
	input := ConnectInput{Username: "user", Host: "127.0.0.1", Port: listener.Addr().(*net.TCPAddr).Port, AuthMethod: "privateKey", PrivateKeyPath: keyPath}
	if err := c.connectTransport(t.Context(), c.conn, input, func(ConnectionProgress) {}); err != nil {
		t.Fatal(err)
	}
	return c, count, meters
}

func TestParallelDownloadCancelAndReuse(t *testing.T) {
	c, count, _ := pooledSFTP(t, false)
	root := t.TempDir()
	for _, name := range []string{"A", "B", "C"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(name), 0600); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	a, err := c.OpenDownload(ctx, filepath.Join(root, "A"))
	if err != nil {
		t.Fatal(err)
	}
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() {
		defer a.Close()
		done <- a.Transfer(io.Discard, 0, func(n, _ int64, _ float64) {
			if n == 0 {
				close(started)
				<-release
			}
		})
	}()
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("first transfer never started")
	}
	for _, name := range []string{"B", "C"} {
		b, err := c.OpenDownload(t.Context(), filepath.Join(root, name))
		if err != nil {
			t.Fatal(err)
		}
		var buf bytes.Buffer
		err = b.Transfer(&buf, 0, nil)
		b.Close()
		if err != nil || buf.String() != name {
			t.Fatal(err, buf.String())
		}
	}
	if count.Load() != 3 {
		t.Fatalf("expected terminal plus two reusable transports, got %d", count.Load())
	}
	cancel()
	close(release)
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestBulkStripesAndVerifiedResume(t *testing.T) {
	c, count, meters := pooledSFTP(t, false)
	root := t.TempDir()
	data := make([]byte, stripeSize+12345)
	for i := range data {
		data[i] = byte(i*37 + i/packetBytes)
	}
	local := filepath.Join(t.TempDir(), "file.bin")
	if err := os.WriteFile(local, data, 0600); err != nil {
		t.Fatal(err)
	}
	source, err := os.Open(local)
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	info, _ := source.Stat()
	identity, _ := c.FileSourceIdentity()
	id := uuid.NewString()
	remote, err := c.ResumeUpload(t.Context(), identity, root, id, info.Name(), source, info.Size(), info.ModTime().UnixNano(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if count.Load() != 3 || len(meters) != 2 {
		t.Fatal("missing upload stripes", count.Load(), len(meters))
	}
	for range 2 {
		if (<-meters).received.Load() < 4<<20 {
			t.Fatal("upload did not split bytes")
		}
	}
	d, err := c.OpenDownload(t.Context(), remote)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	const offset = 777
	var buf bytes.Buffer
	buf.Grow(len(data))
	if err := d.Transfer(&buf, offset, nil); err != nil || !bytes.Equal(buf.Bytes(), data[offset:]) {
		t.Fatal("wrong striped bytes", err)
	}
	if count.Load() != 3 || len(meters) != 2 {
		t.Fatal("missing download stripes or no reuse", count.Load(), len(meters))
	}
	for range 2 {
		if (<-meters).sent.Load() < 4<<20 {
			t.Fatal("download did not split bytes")
		}
	}
}

func TestPoolRejectsChangedKeyAndFallsBack(t *testing.T) {
	c, count, _ := pooledSFTP(t, true)
	for range 2 {
		d, err := c.OpenDownload(t.Context(), t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		d.Close()
	}
	if count.Load() != 2 || len(c.conn.pool.clients) != 0 {
		t.Fatal("unexpected retries or accepted a different host")
	}
}

func TestTransferLimits(t *testing.T) {
	c := &Client{conn: &connection{}}
	for mode, want := range map[string]int{"auto": 4, "throughput": 8, "interactive": 1, "custom:16": 16, "custom:1": 1} {
		if err := c.SetTransferMode(mode); err != nil || c.conn.policy.parallelism() != want {
			t.Fatal(mode, err)
		}
	}
	for _, mode := range []string{"custom:0", "custom:17", "custom:-1", "custom:1.5", "custom:01", ""} {
		if c.SetTransferMode(mode) == nil {
			t.Fatal("accepted invalid limit", mode)
		}
	}
}
