package main

import (
	"context"
	"io"
	"net"
	"sync"
	"testing"
	"time"
)

func TestReachabilityUsesSavedFirstHop(t *testing.T) {
	cfg, err := parseSSHConfig(`
Host gateway
  HostName 2001:db8::1
  Port 2222
Host middle
  HostName internal.gateway
  ProxyJump gateway
Host private
  HostName internal.test
  ProxyJump middle
Host direct
  HostName host.test
  Port 2200
  ProxyJump none
Host unused
  HostName not.requested
`)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	dials := map[string]int{}
	result := cfg.checkHosts(t.Context(), []string{"gateway", "private", "direct", "not-saved"}, func(ctx context.Context, addr string) HostReachability {
		mu.Lock()
		defer mu.Unlock()
		dials[addr]++
		if addr == "host.test:2200" {
			return HostReachability{Issue: "连接超时"}
		}
		return HostReachability{LatencyMS: 8}
	})
	if len(dials) != 2 || dials["[2001:db8::1]:2222"] != 1 || dials["host.test:2200"] != 1 {
		t.Fatalf("unexpected targets: %v", dials)
	}
	if len(result) != 3 || result["private"].LatencyMS != 8 || result["gateway"] != result["private"] || result["direct"].Issue == "" {
		t.Fatalf("wrong reachability results: %v", result)
	}
}

func TestReachabilityNoSSHLogin(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	address := l.Addr().String()
	if status := checkSSHPort(t.Context(), address); status.LatencyMS < 1 || status.Issue != "" {
		t.Fatal(status)
	}
	c, err := l.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(time.Second))
	if n, err := c.Read(make([]byte, 1)); err != io.EOF || n != 0 {
		t.Fatalf("expected immediate close without handshake, got %d, %v", n, err)
	}
	l.Close()
	if status := checkSSHPort(t.Context(), address); status.Issue == "" || status.LatencyMS != 0 {
		t.Fatalf("closed port reported reachable: %+v", status)
	}
}
