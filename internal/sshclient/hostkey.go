package sshclient

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sync"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

var hostKeyMu sync.Mutex

// Called under hostKeyMu. Only an unknown key may trigger a trust prompt.
func knownHostKey(path, host string, remote net.Addr, key ssh.PublicKey) (bool, error) {
	check, err := knownhosts.New(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	err = check(host, remote, key)
	if err == nil {
		return true, nil
	}
	var mismatch *knownhosts.KeyError
	if !errors.As(err, &mismatch) || len(mismatch.Want) > 0 {
		return false, fmt.Errorf("服务器主机密钥校验失败：%w", err)
	}
	return false, nil
}

// HostKeyCallback trusts known keys and asks before persisting a new server key.
// A changed key is always rejected; the user must resolve it outside the app.
func HostKeyCallback(path string, confirm func(string, string) bool) ssh.HostKeyCallback {
	return func(host string, remote net.Addr, key ssh.PublicKey) error {
		hostKeyMu.Lock()
		known, err := knownHostKey(path, host, remote, key)
		hostKeyMu.Unlock()
		if err != nil || known {
			return err
		}
		if confirm == nil || !confirm(host, ssh.FingerprintSHA256(key)) {
			return errors.New("未信任服务器主机密钥")
		}
		// A parallel connection can save this host while the prompt is open.
		// Recheck under the write lock before trusting or appending anything.
		hostKeyMu.Lock()
		defer hostKeyMu.Unlock()
		if known, err := knownHostKey(path, host, remote, key); err != nil || known {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return err
		}
		f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		defer f.Close()
		_, err = fmt.Fprintln(f, knownhosts.Line([]string{knownhosts.Normalize(host)}, key))
		return err
	}
}
