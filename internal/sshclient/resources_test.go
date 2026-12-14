package sshclient

import (
	"bufio"
	"fmt"
	"io"
	"os/exec"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestResourceParsing(t *testing.T) {
	parse := func(prev *counters, data string, second int64) ResourceSample {
		t.Helper()
		result, err := readResources(bufio.NewScanner(strings.NewReader(data)), prev, time.Unix(second, 0))
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	metrics := "mem 2048 512 100 25\nuptime 52.1\nload 0.3 0.7 0.9\ndisk 4000 1000 2900 /mnt/dir name\n" +
		"gpu Example GPU, 98, 1024, 24576, 69, 144.8\ngpu Other GPU, [N/A], 1, 2, N/A, [Not Supported]\nend\n"
	var prev counters
	first := parse(&prev, "cpu 100 20 4\nio 123 100\nnet 300 10 A B\n"+metrics, 1000)
	if first.CPU != nil || first.Read != nil || first.Network[0].RX != nil || first.Memory != 2048 || first.Disks[0].Name != "/mnt/dir name" ||
		len(first.GPUs) != 2 || first.GPUs[0].Total != 24<<30 || *first.GPUs[0].Utilization != 98 || first.GPUs[1].Temperature != nil ||
		first.GPUs[1].Power != nil || first.GPUs[1].Utilization != nil {
		t.Fatal(first)
	}
	second := parse(&prev, "cpu 300 70 4\nio 323 500\nnet 800 90 A B\n"+metrics, 1002)
	if *second.CPU != 75 || *second.Read != 100 || *second.Write != 200 || *second.Network[0].RX != 250 || *second.Network[0].TX != 40 {
		t.Fatal(second)
	}
	reset := parse(&prev, "cpu 10 7 2\nio 2 2\nnet 0 0 A B\n"+metrics, 1003)
	if reset.CPU != nil || reset.Read != nil || reset.Network[0].RX != nil {
		t.Fatal(reset)
	}
	for _, data := range []string{"cpu\nmem\nend\n", "garbage\n", strings.Repeat("?", 70000)} {
		if _, err := readResources(bufio.NewScanner(strings.NewReader(data)), &prev, time.Now()); err == nil {
			t.Fatal("bad sample accepted")
		}
	}
}

func TestResourceShell(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux counters")
	}
	// No request means no scan. One line of stdin yields exactly one reply.
	for _, n := range []int{0, 2} {
		cmd := exec.Command("sh", "-c", linuxResources)
		cmd.Stdin = strings.NewReader(strings.Repeat("sample\n", n))
		data, err := cmd.Output()
		if err != nil || strings.Count(string(data), "end\n") != n {
			t.Fatal(string(data), err)
		}
		scanner := bufio.NewScanner(strings.NewReader(string(data)))
		var prev counters
		for i := 0; i < n; i++ {
			sample, err := readResources(scanner, &prev, time.Now())
			if err != nil || sample.Memory == 0 || sample.Cores == 0 || len(sample.Disks) == 0 {
				t.Fatal(sample, err, string(data))
			}
		}
		if scanner.Scan() {
			t.Fatal("unexpected unsolicited sample")
		}
	}
}

func TestResourceChannelOnlyOnDemand(t *testing.T) {
	server := startSSH(t, nil)
	var sessions, requests atomic.Int32
	closed := make(chan struct{}, 2)
	stalled := make(chan struct{})
	server.mu.Lock()
	server.resourceStream = func(ch ssh.Channel) {
		defer func() { closed <- struct{}{} }()
		n := sessions.Add(1)
		scanner := bufio.NewScanner(ch)
		for scanner.Scan() {
			count := requests.Add(1)
			if n == 2 {
				close(stalled)
				io.Copy(io.Discard, ch)
				return
			}
			fmt.Fprintf(ch, "cpu %d %d 4\nmem 100 33 0 0\nend\n", count*100, count*50)
		}
	}
	server.mu.Unlock()
	c := New(func(TerminalEvent) {}, nil, ssh.InsecureIgnoreHostKey(), nil, nil)
	defer c.Disconnect()
	if _, err := c.Connect(inputFor(server)); err != nil {
		t.Fatal(err)
	}
	if sessions.Load() != 0 {
		t.Fatal("sampled on connect")
	}
	if _, err := c.SampleResources("one"); err != nil {
		t.Fatal(err)
	}
	c.StopResources("different")
	next, err := c.SampleResources("one")
	if err != nil || sessions.Load() != 1 || requests.Load() != 2 || *next.CPU != 50 {
		t.Fatal(next, err)
	}
	c.StopResources("one")
	select {
	case <-closed:
	case <-time.After(2 * time.Second):
		t.Fatal("channel survived stop")
	}
	done := make(chan error, 1)
	go func() { _, err := c.SampleResources("two"); done <- err }()
	select {
	case <-stalled:
	case <-time.After(2 * time.Second):
		t.Fatal("second channel did not open")
	}
	if _, err := c.SampleResources("two"); err == nil {
		t.Fatal("overlapping request")
	}
	c.StopResources("two")
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("inflight request should stop")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("stalled sample was not cancelled")
	}
	if _, err := c.ListSessions(); err != nil {
		t.Fatal("monitor killed SSH", err)
	}
}
