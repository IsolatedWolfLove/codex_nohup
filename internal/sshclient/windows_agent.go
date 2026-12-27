package sshclient

import (
	"bytes"
	"context"
	"errors"
	"os"
	"strings"

	"github.com/google/uuid"
)

// Use a new filename when the agent protocol changes. Windows locks a running
// executable. The new CLI can talk to a previous daemon until it exits.
const (
	agentExecutable  = "nohop-agent-v2.exe"
	legacyExecutable = "nohop-agent.exe"
	agentProbeCMD    = `if defined LOCALAPPDATA (echo %LOCALAPPDATA%\NohopCodex\` + agentExecutable +
		`&if exist "%LOCALAPPDATA%\NohopCodex\` + agentExecutable + `" (echo 1) else (if exist "%LOCALAPPDATA%\NohopCodex\` +
		legacyExecutable + `" (echo legacy) else (echo 0)))`
	agentProbePS = `$d=Join-Path $env:LOCALAPPDATA 'NohopCodex'; $p=Join-Path $d '` + agentExecutable +
		`'; [Console]::Out.WriteLine($p); if(Test-Path -LiteralPath $p){[Console]::Out.Write('1')}elseif(Test-Path -LiteralPath (Join-Path $d '` +
		legacyExecutable + `')){[Console]::Out.Write('legacy')}else{[Console]::Out.Write('0')}`
)

func (c *Client) ensureAgent(conn *connection) (string, bool, error) {
	conn.agentMu.Lock()
	defer conn.agentMu.Unlock()
	if conn.agentPath != "" {
		return conn.agentPath, conn.winCmd, nil
	}
	result, err := execConnectionCommand(conn, agentProbeCMD)
	winCmd := err == nil && result.code == 0 && !strings.Contains(result.stdout, "%LOCALAPPDATA%") && strings.TrimSpace(result.stdout) != ""
	if !winCmd {
		result, err = checked(execConnectionCommand(conn, psCommand(agentProbePS)))
		if err != nil {
			return "", false, err
		}
	}
	remote, status, ok := strings.Cut(strings.ReplaceAll(strings.TrimSpace(result.stdout), "\r\n", "\n"), "\n")
	remote = strings.TrimSpace(remote)
	if !ok || !strings.HasSuffix(remote, agentExecutable) || (status != "0" && status != "1" && status != "legacy") {
		return "", false, errors.New("无法确定 Windows 代理目录")
	}
	if status != "1" {
		if err := c.installAgent(conn, remote, winCmd, status == "0"); err != nil {
			if status != "legacy" {
				return "", false, err
			}
			// SFTP may have been disabled after the original installation.
			remote = strings.TrimSuffix(remote, agentExecutable) + legacyExecutable
		}
	}
	conn.agentPath, conn.winCmd = remote, winCmd
	return remote, winCmd, nil
}

func (c *Client) installAgent(conn *connection, remote string, winCmd, createDir bool) error {
	if len(c.agentBinary) == 0 {
		return errors.New("缺少内嵌 Windows ConPTY 代理，请重新构建应用")
	}
	if createDir {
		cmd := psCommand("New-Item -ItemType Directory -Force -Path (Split-Path " + psQuote(remote) + ") | Out-Null")
		if winCmd {
			dir := remote[:max(0, strings.LastIndexAny(remote, `\/`))]
			if dir == "" {
				return errors.New("无法确定 Windows 代理目录")
			}
			cmd = `if not exist "` + dir + `" mkdir "` + dir + `"`
		}
		if _, err := checked(execConnectionCommand(conn, cmd)); err != nil {
			return err
		}
	}
	ftp, _, err := conn.fileClient()
	if err != nil {
		return err
	}
	defer ftp.Close()
	path := strings.ReplaceAll(remote, `\`, "/")
	temp := path + ".upload-" + uuid.NewString()
	file, err := ftp.OpenFile(temp, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
	if err != nil {
		return err
	}
	size := int64(len(c.agentBinary))
	copyErr := conn.streamFile(context.Background(), file, 0, size, bytes.NewReader(c.agentBinary), &downloadWriter{})
	closeErr := file.Close()
	if err = errors.Join(copyErr, closeErr); err == nil {
		err = ftp.Rename(temp, path)
		if err == nil {
			return nil
		}
		// Two connections can both discover a missing agent before either
		// finishes installing. Only accept a completely published executable.
		if info, statErr := ftp.Lstat(path); statErr == nil && info.Mode().IsRegular() && info.Size() == size {
			err = nil
		}
	}
	_ = ftp.Remove(temp)
	return err
}

func buildAgentCmd(path string, winCmd bool, args ...string) string {
	if winCmd {
		// All agent arguments under winCmd are validated names, ASCII flags or base64 (--cwd-b64).
		return `"` + path + `" ` + strings.Join(args, " ")
	}
	quoted := make([]string, len(args))
	for i, arg := range args {
		quoted[i] = psQuote(arg)
	}
	return psCommand("& " + psQuote(path) + " " + strings.Join(quoted, " "))
}
func (c *Client) agentCommand(conn *connection, args ...string) (commandResult, error) {
	path, winCmd, err := c.ensureAgent(conn)
	if err != nil {
		return commandResult{}, err
	}
	return checked(execConnectionCommand(conn, buildAgentCmd(path, winCmd, args...)))
}
