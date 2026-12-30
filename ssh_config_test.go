package main

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"nohop-codex/internal/sshclient"
)

func TestResolveMultipleIdentities(t *testing.T) {
	config := "Host work\n IdentityFile first\n IdentityFile second\nHost *\n IdentityFile fallback\n"
	host := mustResolveSSHHost(t, config, "work")
	if !reflect.DeepEqual(host.Identities, []string{"first", "second", "fallback"}) || host.Identity != "first" {
		t.Fatalf("unexpected identities: %#v", host)
	}
}

func TestResolveSSHHost(t *testing.T) {
	config := `
Host work
  HostName 100.64.0.8
  User ubuntu
  Port 2222
  IdentityFile ~/.ssh/work_key

Host *
  Port 22
  User fallback
`
	host := mustResolveSSHHost(t, config, "work")
	if host.Host != "100.64.0.8" || host.User != "ubuntu" || host.Port != 2222 {
		t.Fatalf("unexpected host: %#v", host)
	}
	if host.Identity == "" || host.Identity == "~/.ssh/work_key" {
		t.Fatalf("identity was not expanded: %q", host.Identity)
	}
}

func TestParseSSHConfigAliases(t *testing.T) {
	cfg, err := parseSSHConfig("Host one two *.internal !blocked\n  User root\nHost one\n  Port 2200\n")
	if err != nil {
		t.Fatal(err)
	}
	aliases := cfg.aliases
	if len(aliases) != 2 || aliases[0] != "one" || aliases[1] != "two" {
		t.Fatalf("unexpected aliases: %#v", aliases)
	}
}

func TestResolveProxyJump(t *testing.T) {
	config := `
Host bastion
  HostName public.example.com
  User jump-user
  Port 2200
  IdentityFile ~/.ssh/jump

Host private
  HostName 192.168.5.88
  User app
  ProxyJump bastion
`
	target := mustResolveSSHHost(t, config, "private")
	if target.ProxyJump != "bastion" {
		t.Fatalf("unexpected proxy jump: %#v", target)
	}
	host, username, port, err := parseProxyJump("override@bastion:2222")
	if err != nil {
		t.Fatal(err)
	}
	if host != "bastion" || username != "override" || port != 2222 {
		t.Fatalf("unexpected parsed jump: %q %q %d", host, username, port)
	}
}

func mustResolveSSHHost(t *testing.T, content, alias string) sshclient.SSHHost {
	t.Helper()
	cfg, err := parseSSHConfig(content)
	if err != nil {
		t.Fatal(err)
	}
	host, err := cfg.resolve(alias)
	if err != nil {
		t.Fatal(err)
	}
	return host
}

func writeConfigFixture(t *testing.T, dir, name, content string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestSSHIncludesAndProxyChain(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	dir := filepath.Join(home, ".ssh")
	writeConfigFixture(t, dir, "hosts/20.conf", "Host dev\n User fallback\n IdentityFile second\n")
	writeConfigFixture(t, dir, "hosts/10.conf", "Host dev\n User dev-user\n IdentityFile first\n ProxyJump ops@mid:222,inner\n Include settings/*.conf\n IdentityFile after\n")
	writeConfigFixture(t, dir, "settings/common.conf", "Port 2022\n IdentityFile shared\n Host unrelated\n User ignored\n")
	writeConfigFixture(t, dir, "more files/gateways", "Host mid\n HostName gateway.local\n Port 2222\n IdentityFile gw1\n IdentityFile gw2\n ProxyJump first\nHost first\n User first-user\n HostName first.local\nHost inner\n User inner-user\n ProxyJump mid\n")
	raw := "Include=hosts/*.conf \"~/.ssh/more files/gateways\" missing/*.conf # comment\nHost *\n User default\n"
	app := newApp()
	if err := app.SaveSSHConfig(raw, ""); err != nil {
		t.Fatal(err)
	}
	hosts, err := app.ListSSHHosts()
	if err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 4 || hosts[0].Alias != "dev" || hosts[0].User != "dev-user" || hosts[0].Port != 2022 || hosts[1].Port != 2222 || hosts[2].Port != 22 || hosts[3].Alias != "inner" || !reflect.DeepEqual(hosts[0].Identities, []string{"first", "shared", "after", "second"}) {
		t.Fatalf("bad resolution: %#v", hosts)
	}
	cfg, err := app.loadSSHConfig()
	if err != nil {
		t.Fatal(err)
	}
	jumps, err := cfg.proxyJumps("dev", hosts[0].ProxyJump)
	if err != nil {
		t.Fatal(err)
	}
	if len(jumps) != 3 || jumps[0].Host != "first.local" || jumps[0].User != "first-user" || jumps[1].Host != "gateway.local" || jumps[1].User != "ops" || jumps[1].Port != 222 || !reflect.DeepEqual(jumps[1].Identities, []string{"gw1", "gw2"}) || jumps[2].User != "inner-user" {
		t.Fatalf("bad jumps: %#v", jumps)
	}
	if err := app.AddSSHHost("dev", "ssh user@example.com"); err == nil {
		t.Fatal("duplicate included alias accepted")
	}
	if err := app.AddSSHHost("another", "ssh -J first,ops@mid:222 dev"); err != nil {
		t.Fatal(err)
	}
	saved, err := app.GetSSHConfig()
	if err != nil || !strings.HasSuffix(saved, raw) || strings.Contains(saved, "gateway.local") {
		t.Fatalf("config flattened: %q, %v", saved, err)
	}
	host := mustResolveSSHHost(t, saved, "another")
	if host.User != "dev-user" || host.ProxyJump != "first,ops@mid:222" {
		t.Fatalf("wrong imported host %#v", host)
	}
}

func TestInvalidSSHConfigDoesNotOverwrite(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	dir := filepath.Join(home, ".ssh")
	raw := "Host dev\n User dev-user\n"
	writeConfigFixture(t, dir, "config", raw)
	writeConfigFixture(t, dir, "cycle", "Include config\n")
	app := newApp()
	for _, bad := range []string{
		"Include cycle", "Include invalid[", "Include \"unclosed", "Include .",
		"Host dev\n ProxyJump one,", "Host dev\n ProxyJump one\nHost one\n ProxyJump DEV",
		"Host dev\n ProxyJump one:65536", "Host dev\n ProxyJump one,none", "Host dev\n Port 0",
		"Host *\n Port 65536", "Host *.example.org\n ProxyJump gateway,",
		"Host", "Host dev\n ProxyJump \"one,two",
	} {
		if err := app.SaveSSHConfig(bad, raw); err == nil {
			t.Errorf("accepted %q", bad)
		}
		if saved, err := app.GetSSHConfig(); err != nil || saved != raw {
			t.Fatalf("config changed: %q, %v", saved, err)
		}
	}
	writeConfigFixture(t, dir, "config", "Include cycle")
	if _, err := app.ListSSHHosts(); err == nil || !strings.Contains(err.Error(), "循环") {
		t.Fatalf("expected cycle: %v", err)
	}
	if saved, err := app.GetSSHConfig(); err != nil || saved != "Include cycle" {
		t.Fatal("cannot edit invalid config")
	}
}

func TestSSHFirstSaveRejectsRecursiveGlob(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	dir := filepath.Join(home, ".ssh")
	app := newApp()
	for _, content := range []string{"Include config*", "Include nested"} {
		if content == "Include nested" {
			writeConfigFixture(t, dir, "nested", "Include ~/.ssh/c?nfi[g]\n")
		}
		if err := app.SaveSSHConfig(content, ""); err == nil || !strings.Contains(err.Error(), "循环") {
			t.Fatalf("expected a first-save loop for %q: %v", content, err)
		}
		if _, err := os.Stat(filepath.Join(dir, "config")); !os.IsNotExist(err) {
			t.Fatalf("config unexpectedly created: %v", err)
		}
	}
	if err := app.SaveSSHConfig("Include config.d/*.conf", ""); err != nil {
		t.Fatal(err)
	}
}

func TestSSHOptionalIncludeAndMatchScopes(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	dir := filepath.Join(home, ".ssh")
	writeConfigFixture(t, dir, "conditional", "Host leaked\n User unintended\n")
	writeConfigFixture(t, dir, "common", "Match user nobody\n User ignored\nMatch all\n Port 2022\n")
	app := newApp()
	if err := app.SaveSSHConfig("Include config", ""); err == nil || !strings.Contains(err.Error(), "循环") {
		t.Fatalf("accepted recursive Include on first save: %v", err)
	}
	const content = `Include missing.conf
Match host private
  Include conditional
  User ignored
Host first
  Include common
Match exec "unused"
  Include config
  ProxyJump ignored
Match ALL
  User default
Host second
  Port 2222
`
	if err := app.SaveSSHConfig(content, ""); err != nil {
		t.Fatal(err)
	}
	hosts, err := app.ListSSHHosts()
	if err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 2 || hosts[0].Alias != "first" || hosts[0].Port != 2022 || hosts[1].Alias != "second" || hosts[1].Port != 2222 {
		t.Fatalf("unexpected Host scope: %#v", hosts)
	}
	for _, host := range hosts {
		if host.User != "default" || host.ProxyJump != "" {
			t.Fatalf("conditional setting escaped: %#v", host)
		}
	}
}

func TestProxyJumpDestinationIdentity(t *testing.T) {
	const base = "Host dev\n User app\n Port 2222\n ProxyJump "
	for _, route := range []string{"ops@dev", "app@DEV:2223", "gateway,dev:2223"} {
		cfg, err := parseSSHConfig(base + route)
		if err != nil {
			t.Fatal(err)
		}
		jumps, err := cfg.proxyJumps("dev", route)
		if err != nil || len(jumps) != len(strings.Split(route, ",")) {
			t.Fatalf("distinct endpoint %s: %#v, %v", route, jumps, err)
		}
	}
	cfg, err := parseSSHConfig(base + "gateway\nHost gateway\n ProxyJump other\nHost other\n ProxyJump gateway")
	if err != nil {
		t.Fatal(err)
	}
	for _, route := range []string{"dev", "app@DEV:2222", "first,dev:2222", "gateway", "first,first"} {
		if _, err := cfg.proxyJumps("dev", route); err == nil || !strings.Contains(err.Error(), "循环") {
			t.Errorf("expected cycle for %s: %v", route, err)
		}
	}
}

func TestProxyJumpAddresses(t *testing.T) {
	cfg := &sshConfig{}
	jumps, err := cfg.proxyJumps("dest", "one, bob@[2001:db8::1]:2222,[::1]")
	if err != nil || len(jumps) != 3 || jumps[1].User != "bob" || jumps[1].Host != "2001:db8::1" || jumps[1].Port != 2222 || jumps[2].Host != "::1" {
		t.Fatalf("bad jumps %#v: %v", jumps, err)
	}
	if jumps, err := cfg.proxyJumps("dest", "gateway:2201,gateway:2202"); err != nil || len(jumps) != 2 {
		t.Fatalf("different ports: %#v %v", jumps, err)
	}
	if jumps, err := cfg.proxyJumps("dest", "NONE"); err != nil || len(jumps) != 0 {
		t.Fatalf("ProxyJump none: %#v %v", jumps, err)
	}
}

func TestConfigSaveRejectsStaleEditsAndPreservesSymlink(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	dir := filepath.Join(home, ".ssh")
	app := newApp()
	const original = "Host test\n User one\n"
	const latest = "Host test\n User two\n"
	path := writeConfigFixture(t, dir, "config", original)
	if err := app.SaveSSHConfig(latest, original); err != nil {
		t.Fatal(err)
	}
	if err := app.SaveSSHConfig("Host stale", original); err == nil || !strings.Contains(err.Error(), "未覆盖") {
		t.Fatal(err)
	}
	if content, err := app.GetSSHConfig(); err != nil || content != latest {
		t.Fatal(content, err)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Fatal(entries, err)
	}
	if err := os.Rename(path, path+".real"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("config.real", path); err != nil {
		t.Skip(err)
	}
	if err := app.SaveSSHConfig(original, latest); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Readlink(path); err != nil {
		t.Fatal(err)
	}
	if content, err := os.ReadFile(path + ".real"); err != nil || string(content) != original {
		t.Fatal(string(content), err)
	}
}

func TestOnlyOneConcurrentConfigSaveWins(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	app := newApp()
	results := make(chan error, 2)
	for _, text := range []string{"Host one", "Host two"} {
		go func() { results <- app.SaveSSHConfig(text, "") }()
	}
	if first, second := <-results, <-results; (first == nil) == (second == nil) {
		t.Fatal(first, second)
	}
}

func TestConfigEditDetectsExternalReplacement(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	dir := filepath.Join(home, ".ssh")
	app := newApp()
	writeConfigFixture(t, dir, "config", "Host old\n")
	original, err := app.GetSSHConfig()
	if err != nil {
		t.Fatal(err)
	}
	writeConfigFixture(t, dir, "config", "Host new\n")
	if err := app.SaveSSHConfig("Host mine\n", original); err == nil {
		t.Fatal("lost another editor's changes")
	}
	if got, err := app.GetSSHConfig(); err != nil || got != "Host new\n" {
		t.Fatal(got, err)
	}
}

func TestTemporarySSHCommand(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	a := newApp()
	config := "Host target\n  HostName 10.0.0.9\n  User old\nHost gateway\n  HostName 10.0.0.1\n"
	if err := a.SaveSSHConfig(config, ""); err != nil {
		t.Fatal(err)
	}
	input, err := a.ParseSSHCommand(`ssh -J gateway,ci@jump:2200 -i "/keys/work key" -i second dev@target -p 1234`)
	if err != nil || input.Host != "10.0.0.9" || input.Port != 1234 || input.Username != "dev" ||
		input.AuthMethod != "auto" || input.Alias != "" || input.ProxyJump != "gateway,ci@jump:2200" ||
		!reflect.DeepEqual(input.PrivateKeyPaths, []string{"/keys/work key", "second"}) {
		t.Fatalf("unexpected temporary login: %+v %v", input, err)
	}
	for _, bad := range []string{"ssh host echo hi", "ssh -J gateway,gateway target", "ssh -p 65536 host"} {
		if _, err := a.ParseSSHCommand(bad); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
	if got, err := a.GetSSHConfig(); err != nil || got != config {
		t.Fatalf("temporary login modified config: %q %v", got, err)
	}
}
