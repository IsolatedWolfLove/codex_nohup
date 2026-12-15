package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"nohop-codex/internal/sshclient"
)

func TestConnectDoesNotDialMissingSavedAlias(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	dir := filepath.Join(home, ".ssh")
	writeConfigFixture(t, dir, "config", "Include config.d/*.conf\nHost *\n  User test\n")
	path := writeConfigFixture(t, dir, "config.d/work.conf", "Host prod\n HostName prod.example.org\n ProxyJump gateway\n")

	app := newApp()
	app.startup(context.Background())
	hosts, err := app.ListSSHHosts()
	if err != nil || len(hosts) != 1 || hosts[0].ProxyJump != "gateway" {
		t.Fatalf("unexpected initial hosts: %v %v", hosts, err)
	}
	if err := os.Rename(path, path+".disabled"); err != nil {
		t.Fatal(err)
	}

	// The alias was saved in the workspace, but the file is no longer included.
	// Even a wildcard with a default user is insufficient to restore the route.
	_, err = app.Connect(sshclient.ConnectInput{ConnectionID: "saved", Alias: "prod", Host: "prod", Port: 22})
	if err == nil || !strings.Contains(err.Error(), "SSH 配置中找不到主机") || len(app.clients) != 0 {
		t.Fatalf("a missing alias must fail before creating a client: %v", err)
	}
}
