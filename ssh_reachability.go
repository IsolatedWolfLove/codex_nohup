package main

import (
	"context"
	"errors"
	"net"
	"strconv"
	"sync"
	"syscall"
	"time"
)

type HostReachability struct {
	LatencyMS int64  `json:"latencyMs"`
	Issue     string `json:"issue,omitempty"`
}

// Only contact the configured first hop of a saved alias. Never resolve a
// private destination locally or invoke authentication just to draw a card.
func (a *App) CheckSSHHosts(aliases []string) (map[string]HostReachability, error) {
	cfg, err := a.loadSSHConfig()
	if err != nil {
		return nil, err
	}
	return cfg.checkHosts(a.ctx, aliases, checkSSHPort), nil
}

func (cfg *sshConfig) checkHosts(ctx context.Context, aliases []string, check func(context.Context, string) HostReachability) map[string]HostReachability {
	requested := make(map[string]bool, len(aliases))
	for _, alias := range aliases {
		requested[alias] = true
	}
	byAddress := make(map[string][]string)
	results := make(map[string]HostReachability)
	for _, alias := range cfg.aliases {
		if !requested[alias] {
			continue
		}
		host, err := cfg.resolve(alias)
		if err != nil {
			continue
		}
		jumps, err := cfg.proxyJumps(alias, host.ProxyJump)
		if err != nil {
			results[alias] = HostReachability{Issue: "跳板配置有误"}
			continue
		}
		if len(jumps) > 0 {
			host = jumps[0]
		}
		address := net.JoinHostPort(host.Host, strconv.Itoa(host.Port))
		byAddress[address] = append(byAddress[address], alias)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	slots := make(chan struct{}, 6)
	for address, names := range byAddress {
		if ctx.Err() != nil {
			break
		}
		slots <- struct{}{}
		wg.Go(func() {
			defer func() { <-slots }()
			status := check(ctx, address)
			mu.Lock()
			defer mu.Unlock()
			for _, name := range names {
				results[name] = status
			}
		})
	}
	wg.Wait()
	return results
}

func checkSSHPort(ctx context.Context, address string) HostReachability {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	start := time.Now()
	socket, err := (&net.Dialer{}).DialContext(ctx, "tcp", address)
	if err == nil {
		elapsed := time.Since(start)
		_ = socket.Close()
		return HostReachability{LatencyMS: max(1, elapsed.Round(time.Millisecond).Milliseconds())}
	}
	var dns *net.DNSError
	var network net.Error
	switch {
	case errors.As(err, &network) && network.Timeout():
		return HostReachability{Issue: "连接超时"}
	case errors.As(err, &dns):
		return HostReachability{Issue: "地址解析失败"}
	case errors.Is(err, syscall.ECONNREFUSED):
		return HostReachability{Issue: "端口拒绝连接"}
	default:
		return HostReachability{Issue: "端口不可达"}
	}
}
