package sshclient

import (
	"errors"
	"net"
	"testing"

	"golang.org/x/crypto/ssh"
)

type directFileConn struct{ ssh.Conn }

func (directFileConn) User() string { return "alice" }
func (directFileConn) RemoteAddr() net.Addr {
	return &net.TCPAddr{IP: net.IPv4(192, 0, 2, 1), Port: 2222}
}

func TestFileIdentityDirectCompatibility(t *testing.T) {
	conn := &connection{fileRoute: []filePeer{{"db.internal:2222", "alice", "verified"}}, info: ConnectionInfo{Host: "db.internal"}, client: &ssh.Client{Conn: directFileConn{}}}
	if got := conn.sourceIdentity(); got != "db.internal|alice|192.0.2.1:2222" {
		t.Fatalf("legacy direct manifest would no longer match: %q", got)
	}
}

func TestFileIdentityProxyRoute(t *testing.T) {
	gateway := filePeer{"gate.example:22", "ops", "gateway-key"}
	inner := filePeer{"[2001:db8::1]:2201", "bob", "inner-key"}
	target := filePeer{"db.internal:22", "alice", "db-key"}
	identity := func(route ...filePeer) string {
		conn := &connection{fileRoute: route}
		return conn.sourceIdentity()
	}
	first := identity(gateway, target)
	if first == "" || first == "db.internal|alice|0.0.0.0:0" || first != identity(gateway, target) {
		t.Fatalf("unstable or ambiguous transfer identity: %q", first)
	}
	multi := identity(gateway, inner, target)
	if multi == first || multi == identity(inner, gateway, target) {
		t.Fatal("ignored gateway count or order")
	}
	for _, route := range [][]filePeer{{gateway, target}, {gateway, inner, target}} {
		before := identity(route...)
		for i, original := range route {
			host, port, err := net.SplitHostPort(original.address)
			if err != nil {
				t.Fatal(err)
			}
			for _, changed := range []filePeer{
				{net.JoinHostPort("other.internal", port), original.user, original.fingerprint},
				{net.JoinHostPort(host, "2222"), original.user, original.fingerprint},
				{original.address, "other", original.fingerprint},
				{original.address, original.user, "rotated"},
			} {
				route[i] = changed
				if identity(route...) == before {
					t.Fatalf("ignored change at hop %d: %v to %v", i, original, changed)
				}
			}
			route[i] = original
		}
	}
}

func TestFileIdentityOnlyRecordsVerifiedPeersOnce(t *testing.T) {
	key := signer(t).PublicKey()
	rejected := errors.New("host rejected")
	calls := 0
	cfg := &ssh.ClientConfig{User: "alice", HostKeyCallback: func(string, net.Addr, ssh.PublicKey) error {
		calls++
		if calls == 1 {
			return rejected
		}
		return nil
	}}
	conn := &connection{}
	conn.recordFilePeer(cfg)
	if err := cfg.HostKeyCallback("bad:22", nil, key); !errors.Is(err, rejected) || len(conn.fileRoute) != 0 {
		t.Fatal("recorded a rejected host")
	}
	for range 2 {
		if err := cfg.HostKeyCallback("db:2222", nil, key); err != nil {
			t.Fatal(err)
		}
	}
	if calls != 3 || len(conn.fileRoute) != 1 || conn.fileRoute[0] != (filePeer{"db:2222", "alice", ssh.FingerprintSHA256(key)}) {
		t.Fatalf("rekey changed transfer identity or skipped verification: %v", conn.fileRoute)
	}
}

func TestVerifiedRouteIncludesDirectUserPortAndHostKey(t *testing.T) {
	peer := filePeer{"db.internal:2222", "alice", "db-key"}
	identity := func(peer filePeer) string { return (&connection{fileRoute: []filePeer{peer}}).routeIdentity() }
	first := identity(peer)
	if first == "" || first != identity(peer) {
		t.Fatal("unstable direct route")
	}
	for _, other := range []filePeer{
		{"db.internal:22", "alice", "db-key"},
		{"db.internal:2222", "bob", "db-key"},
		{"db.internal:2222", "alice", "new-key"},
		{"elsewhere:2222", "alice", "db-key"},
	} {
		if first == identity(other) {
			t.Fatalf("route unchanged for %#v", other)
		}
	}
}
