package sshclient

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsAgentUpgradeDoesNotReplaceLegacy(t *testing.T) {
	for _, winCmd := range []bool{true, false} {
		c, root := testSFTPWithExec(t, func(dir, cmd string) string {
			if cmd == agentProbeCMD && !winCmd {
				return ""
			}
			return filepath.Join(dir, agentExecutable) + "\r\nlegacy\r\n"
		})
		legacy := filepath.Join(root, legacyExecutable)
		if err := os.WriteFile(legacy, []byte("in use"), 0600); err != nil {
			t.Fatal(err)
		}
		c.agentBinary = bytes.Repeat([]byte("revision2"), 100001)
		got, cmd, err := c.ensureAgent(c.conn)
		if err != nil || cmd != winCmd || got != filepath.Join(root, agentExecutable) {
			t.Fatal(got, cmd, err)
		}
		if data, err := os.ReadFile(got); err != nil || !bytes.Equal(data, c.agentBinary) {
			t.Fatal("incomplete agent", err)
		}
		if data, err := os.ReadFile(legacy); err != nil || string(data) != "in use" {
			t.Fatal("modified running agent", err)
		}
	}
}

func TestWindowsAgentFallback(t *testing.T) {
	for _, status := range []string{"0", "1", "legacy"} {
		c, root := testSFTPWithExec(t, func(dir, cmd string) string {
			return filepath.Join(dir, agentExecutable) + "\r\n" + status
		})
		// No binary to install. Only a previously detected executable may run.
		got, _, err := c.ensureAgent(c.conn)
		switch status {
		case "0":
			if err == nil || got != "" {
				t.Fatal(got, err)
			}
		case "legacy":
			if err != nil || got != filepath.Join(root, legacyExecutable) {
				t.Fatal(got, err)
			}
		case "1":
			if err != nil || got != filepath.Join(root, agentExecutable) {
				t.Fatal(got, err)
			}
		}
	}
}
