package main

import (
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"

	"nohop-codex/internal/sshclient"
)

// A jump is [user@]host[:port]. IPv6 with an explicit port needs brackets.
func parseProxyJump(value string) (host, username string, port int, err error) {
	value = strings.TrimSpace(value)
	invalid := fmt.Errorf("无效的 ProxyJump 地址 %q", value)
	if strings.ContainsAny(value, " \t\r\n/") {
		return "", "", 0, invalid
	}
	host = value
	if at := strings.LastIndexByte(value, '@'); at >= 0 {
		username, host = value[:at], value[at+1:]
		if username == "" || strings.Contains(username, "@") {
			return "", "", 0, invalid
		}
	}
	if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		host = host[1 : len(host)-1]
		if net.ParseIP(host) == nil {
			return "", "", 0, invalid
		}
	} else if strings.Contains(host, ":") && net.ParseIP(host) == nil {
		var portText string
		host, portText, err = net.SplitHostPort(host)
		if err != nil {
			return "", "", 0, invalid
		}
		port, err = strconv.Atoi(portText)
		if err != nil || port < 1 || port > 65535 {
			return "", "", 0, invalid
		}
	}
	if host == "" || strings.ContainsAny(host, "[]") || strings.EqualFold(host, "none") {
		return "", "", 0, invalid
	}
	return host, username, port, nil
}

func (cfg *sshConfig) proxyJumps(alias, value string) ([]sshclient.SSHHost, error) {
	if value == "" || strings.EqualFold(value, "none") {
		return nil, nil
	}
	target, err := cfg.resolve(alias)
	if err != nil {
		return nil, err
	}
	target.ProxyJump = value
	return cfg.proxyJumpsFor(target)
}

func (cfg *sshConfig) proxyJumpsFor(target sshclient.SSHHost) ([]sshclient.SSHHost, error) {
	type hopID struct {
		alias, user string
		port        int
	}
	alias, value := target.Alias, target.ProxyJump
	destination := hopID{strings.ToLower(alias), target.User, target.Port}
	seen := map[hopID]bool{}
	var jumps []sshclient.SSHHost
	var expand func(string) error
	expand = func(value string) error {
		if value == "" || strings.EqualFold(value, "none") {
			return nil
		}
		for i, entry := range strings.Split(value, ",") {
			name, username, port, err := parseProxyJump(entry)
			if err != nil {
				return err
			}
			jump, err := cfg.resolve(name)
			if err != nil {
				return err
			}
			if username != "" {
				jump.User = username
			}
			if port != 0 {
				jump.Port = port
			}
			// Hosts reached on distinct ports can share an address, e.g. a
			// gateway and a second SSH daemon behind a forwarded port.
			id := hopID{strings.ToLower(name), jump.User, jump.Port}
			if seen[id] || id == destination {
				return fmt.Errorf("ProxyJump 循环引用或重复跳板机 %s", name)
			}
			if len(seen) >= 16 {
				return errors.New("ProxyJump 最多支持 16 台跳板机")
			}
			seen[id] = true
			// A comma list explicitly supplies the route to every hop after
			// the first. Only the first may inherit an earlier gateway.
			// If the route starts at the destination alias under another
			// account or port, don't apply the destination's own route twice.
			directGateway := len(seen) == 1 && id.alias == destination.alias
			if i == 0 && !directGateway {
				if err := expand(jump.ProxyJump); err != nil {
					return err
				}
			}
			jumps = append(jumps, jump)
		}
		return nil
	}
	if err := expand(value); err != nil {
		return nil, fmt.Errorf("%s 的 ProxyJump 配置错误：%w", alias, err)
	}
	return jumps, nil
}
