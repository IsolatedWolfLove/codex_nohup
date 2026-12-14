# Nohop Codex notification hook v1
# Only bounded status metadata leaves this process. Never log stdin or return a decision.
import glob
import json
import os
import socket
import subprocess
import sys


def state(tool, data):
    event = data.get("hook_event_name") or data.get("hookEventName")
    if data.get("agent_id") or (data.get("rootConversationId") and
                                data.get("rootConversationId") != data.get("conversationId")):
        return
    if event == "Stop":
        reason = data.get("terminationReason", "")
        if reason == "USER_CANCELED":
            return "cancelled"
        if data.get("error") or reason == "ERROR" or reason.startswith("MAX_"):
            return "failed"
        if tool == "agy" and data.get("fullyIdle") is False:
            return "background"
        return "done"
    if event == "Notification":
        if data.get("notification_type") in ("permission_prompt", "elicitation_dialog",
                                              "elicitation_url_dialog", "agent_needs_input"):
            return "waiting"
        return
    return {"UserPromptSubmit": "running", "PreInvocation": "running",
            "PermissionRequest": "waiting", "PostToolUse": "running",
            "StopFailure": "failed", "Interrupt": "cancelled"}.get(event)


def session_name():
    if os.environ.get("TMUX_PANE"):
        return subprocess.check_output(
            ["tmux", "display-message", "-p", "-t", os.environ["TMUX_PANE"], "#{session_name}"],
            timeout=1, stderr=subprocess.DEVNULL).decode().strip()
    return os.environ.get("STY", "").partition(".")[2]


def main():
    tool = sys.argv[1]
    if len(sys.argv) == 3:
        session, phase = sys.argv[2], "test"
    else:
        data = json.load(sys.stdin)
        phase = state(tool, data)
        if not phase:
            return
        session = session_name()
    if not session:
        return
    os.chdir(os.path.dirname(os.path.realpath(__file__)))
    payload = json.dumps([session, tool, phase]).encode()
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sender:
        sender.setblocking(False)
        for path in glob.glob("watch-*.sock"):
            try:
                sender.sendto(payload, path)
            except OSError:
                pass


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # A closed terminal or old CLI payload must not interrupt the agent.
        pass
