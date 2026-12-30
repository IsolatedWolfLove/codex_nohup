# Nohop Codex notification hook v1
# Shared Codex routing v6
# Only bounded status metadata leaves this process. Never log stdin or return a decision.
import fcntl
import glob
import hashlib
import json
import os
import socket
import subprocess
import sys
import tempfile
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


def send(paths, sessions, tool, phase, binding=None, observed=None, records=None):
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sender:
        sender.setblocking(False)
        for path in paths:
            try:
                if records and path.startswith("watch-v2-live-t-state-"):
                    for record in records:
                        sender.sendto(json.dumps(record, ensure_ascii=False).encode(), path)
                elif binding and path.startswith("watch-v2-"):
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


def read_state(tool):
    # Atomic replacement lets every device read the same snapshot, without
    # consuming another device's notifications or locking out a writer.
    try:
        fd = os.open("status-" + tool + ".json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return {}, []
    with os.fdopen(fd, "rb") as f:
        data = json.loads(f.read(512 * 1024))
    cutoff = int(time.time() * 1000) - 7 * 86400000
    active, results = data["active"], data["results"]
    if len(active) > 128 or len(results) > 100:
        raise ValueError("invalid state size")
    for name, row in active.items():
        if name != row["sessionName"] or row["phase"] not in ("running", "waiting", "background"):
            raise ValueError("invalid active state")
    for row in results:
        if row["phase"] not in ("done", "failed", "cancelled"):
            raise ValueError("invalid result")
    for row in [*active.values(), *results]:
        if (row["tool"] != tool or not isinstance(row["at"], int) or not isinstance(row["sessionName"], str)
                or len(row["sessionName"].encode()) > 256 or len(bytes.fromhex(row["eventId"])) != 16):
            raise ValueError("invalid hook metadata")
    active = {name: row for name, row in active.items() if row["at"] >= cutoff}
    results = [row for row in results if row["at"] >= cutoff]
    return active, results


def write_state(tool, active, results):
    while len(active) > 128:
        del active[next(iter(active))]
    with tempfile.NamedTemporaryFile(dir=".", delete=False) as f:
        try:
            f.write(json.dumps({"active": active, "results": results[-100:]}, ensure_ascii=False).encode())
            f.flush()
            os.replace(f.name, "status-" + tool + ".json")
        finally:
            if os.path.exists(f.name):
                os.unlink(f.name)


def shared_sessions(active, token, submit, panes):
    # The listener may be gone when Stop arrives. Keep only a thread digest
    # on active sessions, never the thread ID, cwd, title or tool payload.
    previous = {name for name, row in active.items() if row.get("thread") == token}
    if previous and not submit:
        return previous
    candidates = {name for _, name, same_dir, _ in panes if same_dir} or {row[1] for row in panes}
    # Don't reserve candidates forever after a lost Stop or a reboot.
    other = {name for name, row in active.items() if row.get("thread") != token
             and 0 <= time.monotonic() - row["sample"] < 600}
    available = candidates - other or candidates
    return available & {name for _, name, _, busy in panes if busy} or available


def remember(tool, phase, sessions, submit=False, shared=None, observed=None):
    # Serialize the small read-modify-write across simultaneous CLI hooks.
    # Never wait on a busy disk lock for the duration of the CLI timeout.
    directory = os.open(".", os.O_RDONLY | os.O_DIRECTORY)
    try:
        deadline = time.monotonic() + 0.2
        while True:
            try:
                fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.01)
        active, results = read_state(tool)
        if shared:
            sessions = shared_sessions(active, *shared)
        now = int(time.time() * 1000)
        records = []
        for name in sorted(sessions)[:128]:
            if not name or len(name.encode()) > 256 or any(ord(c) < 32 for c in name):
                continue
            old = active.get(name, {})
            if observed is not None:
                # Only clear the turn which owned this spinner. Inactivity
                # does not create a completion or overwrite an explicit Stop.
                if old and old["sample"] <= observed[name]:
                    del active[name]
                continue
            active.pop(name, None)
            row = {"sessionName": name, "tool": tool, "phase": phase, "at": now,
                   "eventId": os.urandom(16).hex()}
            if not submit and 0 < old.get("start", 0) <= now:
                row["start"] = old["start"]
            elif phase == "running":
                row["start"] = now
            records.append(row)
            if phase in ("running", "waiting", "background"):
                active[name] = dict(row, sample=time.monotonic())
                if shared:
                    active[name]["thread"] = shared[0]
            else:
                results.append(row)
        write_state(tool, active, results)
        return records
    finally:
        os.close(directory)


def health(tool, problem=None):
    # The marker is deliberately content-free apart from a fixed error code.
    if tool not in ("codex", "claude", "agy"):
        return
    path = os.path.join(os.path.dirname(os.path.realpath(__file__)), "fault-" + tool)
    try:
        if problem:
            with tempfile.NamedTemporaryFile(dir=os.path.dirname(path), delete=False) as f:
                f.write(problem.encode())
            os.replace(f.name, path)
        elif os.path.isfile(path):
            os.unlink(path)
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
            if os.path.isfile("status-codex.json"):
                try:
                    remember("codex", "idle", stopped, observed=observed)
                except Exception:
                    health("codex", "storage")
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
    if tool not in ("codex", "claude", "agy"):
        return
    paths = glob.glob("watch-*.sock")
    if len(sys.argv) == 3:
        send(paths, {sys.argv[2]}, tool, "test")
        return
    data = json.load(sys.stdin)
    phase = state(tool, data)
    if (paths and tool == "codex" and not data.get("agent_id") and not os.environ.get("STY")
            and (phase == "running" or data.get("hook_event_name") == "PermissionRequest")):
        try:
            start_prompt_watch()
        except OSError:
            # A host without advisory locks can still deliver hook events.
            pass
    if not phase:
        return
    binding = shared = None
    submit = data.get("hook_event_name") == "UserPromptSubmit"
    session = session_name()
    if session:
        sessions = {session}
    elif tool == "codex" and data.get("session_id"):
        try:
            panes = [[pane, name, path == data.get("cwd"), busy]
                     for pane, name, path, busy, _ in codex_panes()]
        except (FileNotFoundError, subprocess.CalledProcessError):
            # A CLI started outside tmux is normal. A bound Stop can still
            # be routed from disk if the last pane exited before its hook.
            panes = []
        if not panes and (submit or not os.path.isfile("status-codex.json")):
            return
        token = hashlib.sha256(data["session_id"].encode()).hexdigest()
        shared = (token, submit, panes)
        binding = json.dumps([token, phase, submit, panes]).encode()
        # Older clients on the same host can only receive plain status events.
        candidates = [row for row in panes if row[2]] or panes
        sessions = {row[1] for row in candidates if row[3]} or {row[1] for row in candidates}
    else:
        return
    records = None
    try:
        records = remember(tool, phase, sessions, submit, shared)
        health(tool)
    except Exception:
        health(tool, "storage")
    # A new listener may have bound its socket during the disk update.
    send(glob.glob("watch-*.sock"), sessions, tool, phase, binding, records=records)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # A closed terminal or old CLI payload must not interrupt the agent.
        if len(sys.argv) > 1:
            health(sys.argv[1], "runtime")
