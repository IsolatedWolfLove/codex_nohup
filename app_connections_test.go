package main

import (
	"context"
	"fmt"
	"nohop-codex/internal/sshclient"
	"testing"
)

func TestTerminalConnectionRouting(t *testing.T) {
	first, second := &sshclient.Client{}, &sshclient.Client{}
	a := &App{clients: map[string]*sshclient.Client{"a": first, "b": second}}
	for _, test := range []struct {
		id       string
		client   *sshclient.Client
		terminal string
	}{{"a:same", first, "same"}, {"b:same", second, "same"}} {
		c, terminal, err := a.terminalClient(test.id)
		if err != nil || c != test.client || terminal != test.terminal {
			t.Fatalf("wrong route for %s: %v", test.id, err)
		}
	}
	for _, id := range []string{"missing:same", "unscoped"} {
		if _, _, err := a.terminalClient(id); err == nil {
			t.Fatalf("accepted %s", id)
		}
	}
}

func TestClientLifetimeAndScopedRequests(t *testing.T) {
	a := newApp()
	a.startup(context.Background())
	for i := range 50 {
		id := fmt.Sprint(i)
		if _, err := a.Connect(sshclient.ConnectInput{ConnectionID: id, Host: "invalid", Username: "test", Port: 70000}); err == nil {
			t.Fatal("expected validation failure")
		}
	}
	if len(a.clients) != 0 {
		t.Fatal("retained failed clients", len(a.clients))
	}
	first := a.newClient("same")
	a.clients["same"] = first
	handle := "same:" + first.InstanceID()
	if got, err := a.client(handle); got != first || err != nil {
		t.Fatal(err)
	}
	if _, err := a.boundClient("same"); err == nil {
		t.Fatal("accepted an unscoped write")
	}
	a.clients["same"] = a.newClient("same")
	if _, err := a.client(handle); err == nil {
		t.Fatal("stale request routed to another login")
	}
	if err := a.DeleteFile(handle, "/old"); err == nil || err.Error() != "连接已更换，请重新打开页面" {
		t.Fatal(err)
	}
	a.Disconnect("same")
	a.Disconnect("same")
	if len(a.clients) != 0 {
		t.Fatal("retained disconnected client")
	}
}
