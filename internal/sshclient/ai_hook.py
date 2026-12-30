# Nohop Codex notification hook v1
# Shared Codex routing v5
# Only bounded status metadata leaves this process. Never log stdin or return a decision.
import fcntl
import glob
import hashlib
import json
import os
import socket
import subprocess
import sys
import time


def state(tool, data):
    event = data.get("hook_event_name") or data.get("hookEventName")
    if data.get("agent_id") or (data.get("rootConversationId") and
                                data.get("rootConversationId") != data.get("conversationId")):
        return
    # PermissionRequest runs BEFORE Codex decides whether a human will be
    # prompted. Automatic review goes through the same hook.
    if tool == "codex" and event == "PermissionRequest":
        return
    if event == "Stop":
        reason = str(data.get("terminationReason") or data.get("termination_reason") or "").upper()
        if reason in ("USER_CANCELED", "USER_CANCELLED", "CANCELLED", "CANCELED", "INTERRUPTED", "ABORTED"):
            return "cancelled"
        if (data.get("error") or reason in ("ERROR", "FAILED", "TIMEOUT")
                or reason.startswith(("MAX_", "QUOTA", "RATE_LIMIT", "USAGE_LIMIT", "INSUFFICIENT_QUOTA"))):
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


def codex_panes():
    # A shared Codex app server has no TMUX_PANE. Read only tmux metadata,
    # never pane contents. Keep paths and titles inside this process.
    rows = subprocess.check_output(
        ["tmux", "list-panes", "-a", "-F",
         "#{pane_id}\t#{session_name}\t#{pane_current_command}\t#{pane_current_path}\t#{pane_title}"],
        timeout=1, stderr=subprocess.DEVNULL).decode(errors="replace")
    for row in rows.splitlines():
        fields = row.split("\t", 4)
        if len(fields) != 5:
            continue
        pane, name, cmd, path, title = fields
        if cmd != "codex":
            continue
        busy = any(len(word) == 1 and word in "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏" for word in title.split())
        # Codex alternates the punctuation while a prompt is open.
        waiting = title.partition(" | ")[0] in ("[ ! ] Action Required", "[ . ] Action Required")
        yield pane, name, path, busy, waiting


def send(paths, sessions, tool, phase, binding=None, observed=None):
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sender:
        sender.setblocking(False)
        for path in paths:
            try:
                if binding and path.startswith("watch-v2-"):
                    sender.sendto(binding, path)
                else:
                    # Older listeners blindly relay plain events over SSH.
                    value = phase
                    if not path.startswith("watch-v2-live-"):
                        if phase in ("idle", "keepalive"):
                            continue
                        if phase == "resumed":
                            value = "running"
                    for name in sessions:
                        event = [name, tool, value]
                        if observed is not None and path.startswith("watch-v2-live-t-"):
                            event.append(observed[name])
                        sender.sendto(json.dumps(event).encode(), path)
            except OSError:
                pass


def watch_prompts():
    # The TUI displays both Questions and manual approvals after hooks return.
    # Both carry a pane-local marker, so never broadcast waiting by directory.
    previous, notified = set(), set()
    observed, idle_samples = {}, {}
    next_keepalive = 0
    script = os.stat(__file__)
    idle_since = time.monotonic()
    while time.monotonic() - idle_since < 3:
        paths = glob.glob("watch-*.sock")
        if not paths or not os.path.samestat(script, os.stat(__file__)):
            return
        # Abrupt SSH disconnects can leave a socket filename behind.
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as probe:
            for path in paths:
                try:
                    probe.connect(path)
                    break
                except OSError:
                    continue
            else:
                return
        try:
            # The listener compares this host-local monotonic timestamp to
            # hook events. A slow poll must not claim a newer turn's spinner.
            sampled_at = time.monotonic()
            panes = list(codex_panes())
        except (OSError, subprocess.SubprocessError):
            # A failed probe is never evidence that a turn stopped.
            idle_samples.clear()
            previous.clear()
            time.sleep(0.5)
            continue
        waiting = {name for _, name, _, _, prompt in panes if prompt}
        running = {name for _, name, _, busy, _ in panes if busy}
        active = waiting | running
        if active:
            idle_since = time.monotonic()
        # Some interrupted turns never run Stop. Only infer inactivity after
        # seeing a spinner, then four good samples without any active pane.
        for name in running:
            observed[name] = sampled_at
        idle_samples = {name: idle_samples.get(name, 0) + 1 for name in observed.keys() - active}
        stopped = {name for name, count in idle_samples.items() if count >= 4}
        if stopped:
            send(paths, stopped, "codex", "idle", observed=observed)
            for name in stopped:
                del observed[name]
        if running and time.monotonic() >= next_keepalive:
            # Host-local only. The listener never forwards keepalives over SSH.
            send(paths, running, "codex", "keepalive", observed=observed)
            next_keepalive = time.monotonic() + 30
        if not panes:
            previous.clear()
            time.sleep(0.5)
            continue
        # Confirm the marker across two samples and send once per prompt.
        confirmed = waiting & previous
        if confirmed - notified:
            send(paths, confirmed - notified, "codex", "waiting")
        resumed = (notified - waiting) & running
        if resumed:
            send(paths, resumed, "codex", "resumed", observed=observed)
        notified = (notified & waiting) | confirmed
        previous = waiting
        time.sleep(0.5)


def start_prompt_watch():
    # One short-lived observer shared by all panes, including older clients.
    # Inherit only the lock, never the hook's stdin or output streams.
    with open(__file__, "rb") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        subprocess.Popen([sys.executable, "-I", __file__, "--watch-prompts"],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         pass_fds=(lock.fileno(),), start_new_session=True)


def main():
    tool = sys.argv[1]
    os.chdir(os.path.dirname(os.path.realpath(__file__)))
    if tool == "--watch-prompts":
        watch_prompts()
        return
    paths = glob.glob("watch-*.sock")
    if not paths:
        return
    binding = None
    if len(sys.argv) == 3:
        sessions, phase = {sys.argv[2]}, "test"
    else:
        data = json.load(sys.stdin)
        phase = state(tool, data)
        if (tool == "codex" and not data.get("agent_id") and not os.environ.get("STY")
                and (phase == "running" or data.get("hook_event_name") == "PermissionRequest")):
            try:
                start_prompt_watch()
            except OSError:
                # A host without advisory locks can still deliver hook events.
                pass
        if not phase:
            return
        session = session_name()
        if session:
            sessions = {session}
        elif tool == "codex" and data.get("session_id"):
            panes = [[pane, name, path == data.get("cwd"), busy]
                     for pane, name, path, busy, _ in codex_panes()]
            if not panes:
                return
            token = hashlib.sha256(data["session_id"].encode()).hexdigest()
            submit = data.get("hook_event_name") == "UserPromptSubmit"
            binding = json.dumps([token, phase, submit, panes]).encode()
            # Older clients on the same host can only receive plain status events.
            candidates = [row for row in panes if row[2]] or panes
            sessions = {row[1] for row in candidates if row[3]} or {row[1] for row in candidates}
        else:
            return
    send(paths, sessions, tool, phase, binding)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # A closed terminal or old CLI payload must not interrupt the agent.
        pass
