package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"

	"nohop-codex/internal/sshclient"
)

func sshConfigPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".ssh", "config"), nil
}

// Editing always targets the original file. Included files are read only when
// resolving hosts and must never be flattened into the user's main config.
func (a *App) GetSSHConfig() (string, error) {
	path, err := sshConfigPath()
	if err != nil {
		return "", err
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	return string(data), err
}

func (a *App) SaveSSHConfig(content, original string) error {
	a.configMu.Lock()
	defer a.configMu.Unlock()
	path, err := sshConfigPath()
	if err != nil {
		return err
	}
	cfg, err := parseSSHConfig(content)
	if err != nil {
		return err
	}
	// Wildcard blocks may not yet match a saved alias. Validate their
	// syntax even when there is no concrete route to resolve.
	for _, block := range cfg.blocks {
		if value := block.values["port"]; value != "" {
			if _, err := configPort(value); err != nil {
				return err
			}
		}
		route := block.values["proxyjump"]
		if route != "" && !strings.EqualFold(route, "none") {
			for _, entry := range strings.Split(route, ",") {
				if _, _, _, err := parseProxyJump(entry); err != nil {
					return err
				}
			}
		}
	}
	// Reject cycles and malformed routes before overwriting the main file.
	for _, alias := range cfg.aliases {
		host, err := cfg.resolve(alias)
		if err != nil {
			return err
		}
		if _, err := cfg.proxyJumps(alias, host.ProxyJump); err != nil {
			return err
		}
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	// Replace the target, preserving a user's symlink into their dotfiles.
	if _, err := os.Lstat(path); err == nil {
		path, err = filepath.EvalSymlinks(path)
		if err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".nohop-config-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err = tmp.WriteString(content); err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	// Check immediately before replacement, including changes from AddSSHHost.
	current, err := a.GetSSHConfig()
	if err != nil {
		return err
	}
	if current != original {
		return errors.New("SSH 配置已被其他操作修改，未覆盖磁盘文件。请复制草稿后重新打开配置并合并修改")
	}
	return os.Rename(tmp.Name(), path)
}

type configBlock struct {
	// Each enclosing Host must also match an included directive.
	scope      [][]string
	values     map[string]string
	identities []string
}

type sshConfig struct {
	blocks  []configBlock
	aliases []string
}

type configParser struct {
	sshConfig
	dir         string
	pendingPath string
	seen        map[string]bool
	stack       map[string]bool
	files       int
}

func parseSSHConfig(content string) (*sshConfig, error) {
	path, err := sshConfigPath()
	if err != nil {
		return nil, err
	}
	p := configParser{dir: filepath.Dir(path), seen: map[string]bool{}, stack: map[string]bool{}}
	if real, err := filepath.EvalSymlinks(path); err == nil {
		p.stack[real] = true
	} else if errors.Is(err, os.ErrNotExist) {
		p.pendingPath = path
		p.stack[path] = true
	}
	if err := p.parse(strings.NewReader(content), path, nil); err != nil {
		return nil, err
	}
	return &p.sshConfig, nil
}

func configDirective(line string) (key, value string, unclosedQuote bool) {
	line = strings.TrimSpace(line)
	var quote rune
	escaped := false
comments:
	for i, ch := range line {
		switch {
		case escaped:
			escaped = false
		case ch == '\\' && quote != '\'':
			escaped = true
		case quote != 0:
			if ch == quote {
				quote = 0
			}
		case ch == '"' || ch == '\'':
			quote = ch
		case ch == '#' && (i == 0 || line[i-1] == ' ' || line[i-1] == '\t'):
			line = strings.TrimSpace(line[:i])
			break comments
		}
	}
	i := strings.IndexAny(line, " \t=")
	if i == -1 {
		return strings.ToLower(line), "", quote != 0
	}
	return strings.ToLower(line[:i]), strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line[i:]), "=")), quote != 0
}

func (p *configParser) parse(r io.Reader, path string, parent [][]string) error {
	scope := parent
	skipMatch := false
	var block *configBlock
	scanner := bufio.NewScanner(r)
	scanner.Buffer(nil, 1024*1024)
	line := 0
	for scanner.Scan() {
		line++
		key, value, unclosedQuote := configDirective(scanner.Text())
		// Never apply an unsupported conditional block unconditionally, or
		// evaluate its Includes. Match all restores the caller's scope.
		if key == "match" {
			skipMatch = !strings.EqualFold(value, "all")
			scope, block = parent, nil
			continue
		}
		if skipMatch && key != "host" {
			continue
		}
		switch key {
		case "host":
			skipMatch = false
			patterns, err := sshCommandWords(value)
			if err != nil || len(patterns) == 0 || patterns[0] == "" {
				return fmt.Errorf("%s:%d: Host 缺少主机名或引号未闭合", path, line)
			}
			scope = append(parent[:len(parent):len(parent)], patterns)
			block = nil
			for _, alias := range patterns {
				lower := strings.ToLower(alias)
				if !strings.HasPrefix(alias, "!") && !strings.ContainsAny(alias, "*?") && !p.seen[lower] && matchesScope(alias, scope) {
					p.aliases = append(p.aliases, alias)
					p.seen[lower] = true
				}
			}
		case "include":
			paths, err := sshCommandWords(value)
			if err != nil || len(paths) == 0 {
				return fmt.Errorf("%s:%d: Include 路径为空或引号未闭合", path, line)
			}
			for _, pattern := range paths {
				if err := p.include(pattern, scope); err != nil {
					return fmt.Errorf("%s:%d: Include %q: %w", path, line, pattern, err)
				}
			}
			// Resume the caller's Host scope, in a new block so that values
			// from the included file retain their position in the search order.
			block = nil
		case "hostname", "user", "port", "identityfile", "proxyjump":
			if unclosedQuote {
				return fmt.Errorf("%s:%d: %s 引号未闭合", path, line, key)
			}
			value = strings.Trim(value, "\"'")
			if value == "" {
				return fmt.Errorf("%s:%d: %s 缺少值", path, line, key)
			}
			if block == nil {
				p.blocks = append(p.blocks, configBlock{scope: scope, values: map[string]string{}})
				block = &p.blocks[len(p.blocks)-1]
			}
			if key == "identityfile" {
				block.identities = append(block.identities, expandIdentity(value))
			} else if _, exists := block.values[key]; !exists {
				block.values[key] = value
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("%s:%d: %w", path, line+1, err)
	}
	return nil
}

func (p *configParser) include(pattern string, scope [][]string) error {
	if pattern == "" {
		return errors.New("路径为空")
	}
	// Relative Include patterns in a user config are rooted in ~/.ssh,
	// including those occurring inside another included file.
	pattern = expandIdentity(pattern)
	if !filepath.IsAbs(pattern) {
		pattern = filepath.Join(p.dir, pattern)
	}
	// Glob cannot find a config file that is about to be created. Check
	// the prospective path as well, including in nested Includes.
	if p.pendingPath != "" {
		matched, err := filepath.Match(filepath.Clean(pattern), p.pendingPath)
		if err != nil {
			return err
		}
		if matched {
			return fmt.Errorf("检测到循环引用 %s", p.pendingPath)
		}
	}
	paths := []string{pattern}
	if strings.ContainsAny(pattern, "*?[") {
		var err error
		paths, err = filepath.Glob(pattern)
		if err != nil {
			return err
		}
	}
	for _, path := range paths {
		real, err := filepath.EvalSymlinks(path)
		if errors.Is(err, os.ErrNotExist) {
			continue // A missing literal Include is optional, like an unmatched glob.
		}
		if err != nil {
			return err
		}
		if p.stack[real] {
			return fmt.Errorf("检测到循环引用 %s", path)
		}
		p.files++
		if len(p.stack) >= 16 || p.files > 1024 {
			return errors.New("Include 嵌套层数或文件数过多")
		}
		info, err := os.Stat(real)
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("%s 不是普通文件", path)
		}
		f, err := os.Open(real)
		if err != nil {
			return err
		}
		p.stack[real] = true
		err = p.parse(f, path, scope)
		delete(p.stack, real)
		f.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func matchesScope(alias string, scope [][]string) bool {
	for _, patterns := range scope {
		if !hostMatches(alias, patterns) {
			return false
		}
	}
	return true
}

func hostMatches(alias string, patterns []string) bool {
	matched := false
	for _, raw := range patterns {
		negative := strings.HasPrefix(raw, "!")
		pattern := strings.TrimPrefix(raw, "!")
		ok, _ := filepath.Match(strings.ToLower(pattern), strings.ToLower(alias))
		if ok && negative {
			return false
		}
		if ok {
			matched = true
		}
	}
	return matched
}

func expandIdentity(value string) string {
	if strings.HasPrefix(value, "~/") || strings.HasPrefix(value, "~"+string(filepath.Separator)) {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, value[2:])
		}
	}
	return os.ExpandEnv(value)
}

func configPort(value string) (int, error) {
	port, err := strconv.Atoi(value)
	if err != nil || port < 1 || port > 65535 {
		return 0, fmt.Errorf("端口 %q 无效", value)
	}
	return port, nil
}

func (cfg *sshConfig) resolve(alias string) (sshclient.SSHHost, error) {
	result := sshclient.SSHHost{Alias: alias, Host: alias, Port: 22}
	values := map[string]string{}
	for _, block := range cfg.blocks {
		if !matchesScope(alias, block.scope) {
			continue
		}
		result.Identities = append(result.Identities, block.identities...)
		for key, value := range block.values {
			if _, exists := values[key]; !exists {
				values[key] = value
			}
		}
	}
	if value := values["hostname"]; value != "" {
		result.Host = value
	}
	result.User = values["user"]
	if result.User == "" {
		if current, err := user.Current(); err == nil {
			result.User = current.Username
		}
	}
	if value := values["port"]; value != "" {
		port, err := configPort(value)
		if err != nil {
			return result, fmt.Errorf("%s 的%w", alias, err)
		}
		result.Port = port
	}
	if len(result.Identities) > 0 {
		result.Identity = result.Identities[0]
	}
	result.ProxyJump = values["proxyjump"]
	return result, nil
}

func (a *App) loadSSHConfig() (*sshConfig, error) {
	content, err := a.GetSSHConfig()
	if err != nil {
		return nil, err
	}
	return parseSSHConfig(content)
}

func (a *App) ListSSHHosts() ([]sshclient.SSHHost, error) {
	cfg, err := a.loadSSHConfig()
	if err != nil {
		return nil, err
	}
	hosts := make([]sshclient.SSHHost, 0, len(cfg.aliases))
	for _, alias := range cfg.aliases {
		host, err := cfg.resolve(alias)
		if err != nil {
			return nil, err
		}
		hosts = append(hosts, host)
	}
	return hosts, nil
}
