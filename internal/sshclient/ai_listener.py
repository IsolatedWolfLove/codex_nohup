# ai_checks.py is embedded first. One private listener per connection.
# Never forward tmux metadata, thread digests or arbitrary hook payloads.
import select
import socket
import subprocess
import sys
import time
import uuid

bindings = {}
running = {}
turn_started = {}
waiting = set()
ended = {}
rechecks = []
recovering = {}
recovery_frames = {}
recovering_prompts = set()
recent = set()
snapshot_times = {}
watched = set()
heartbeat = 25
# Bound stale indicators even on screen, older hooks and custom titles
# without a spinner. Active tmux turns renew this on the host.
stale_after = 600


def codex_sessions(token, phase, submit, panes):
    # A turn can enter a permission dialog or stop animating after submit.
    # Follow the same pane even when other terminals in this project start.
    live = {pane for pane, _, _, _ in panes}
    previous = bindings.pop(token, {}).keys() & live
    if previous and not submit:
        selected = previous
    else:
        candidates = {pane for pane, _, same_dir, _ in panes if same_dir} or live
        # A new submit can arrive before its spinner. Don't send it to a
        # pane that is already busy with a different, identified thread.
        taken = {next(iter(ids)) for ids in bindings.values() if len(ids) == 1}
        available = candidates - taken or candidates
        spinning = {pane for pane, _, _, busy in panes if busy}
        selected = available & spinning or available
    if phase in ("running", "waiting") and selected:
        if len(bindings) >= 256:
            bindings.pop(next(iter(bindings)))
        bindings[token] = {pane: name for pane, name, _, _ in panes if pane in selected}
    # Fan out ties, coalescing multiple panes of one tmux session.
    return {name for pane, name, _, _ in panes if pane in selected}


def status(name, tool, phase, observed_at=None, record=None, since=None):
    if watched and tool not in watched:
        return
    if tool == "codex" and phase != "test":
        now = time.monotonic()
        if observed_at is None:
            observed_at = now
        elif not 0 <= observed_at <= now:
            return
        if phase == "spinning":
            # Only fill a missing start. A delayed observer sample must not
            # undo a prompt, explicit result or silent reset from this turn.
            if name in running or name in waiting or observed_at <= ended.get(name, -1):
                return
            phase = "running"
        if phase == "keepalive":
            if name in running and observed_at >= running[name]:
                running[name] = observed_at
            return
        if phase == "resumed":
            # A previous question may have been dismissed and stopped
            # between samples. Don't resurrect it after a result or abort.
            if name not in waiting:
                return
            phase = "running"
        if phase == "idle":
            # Match the last spinner against the start of the turn. A tool
            # refresh extends the timeout without starting another turn.
            if name not in running:
                return
            started = turn_started.get(name, running[name])
            if observed_at < started or now - started < 1.5:
                return
            for token, panes in list(bindings.items()):
                if name in panes.values():
                    remaining = {pane: session for pane, session in panes.items() if session != name}
                    if remaining:
                        bindings[token] = remaining
                    else:
                        del bindings[token]
        recovering.pop(name, None)
        recovering_prompts.discard(name)
        if phase == "waiting":
            waiting.add(name)
        else:
            waiting.discard(name)
        if phase == "running":
            ended.pop(name, None)
            running[name] = observed_at
            turn_started[name] = since if type(since) in (int, float) and 0 <= since <= observed_at else observed_at
        else:
            running.pop(name, None)
            turn_started.pop(name, None)
            if phase in ("done", "failed", "cancelled", "idle"):
                if len(ended) >= 256:
                    ended.pop(next(iter(ended)))
                ended[name] = now
    # SSH logins can have an ASCII locale. Keep the wire format portable.
    print(json.dumps(record or [name, tool, phase]), flush=True)


def public_record(row):
    return {k: row[k] for k in ("sessionName", "tool", "phase", "at", "start", "eventId") if k in row}


def dispatch(data):
    event = json.loads(data)
    if isinstance(event, dict):
        # A hook can commit before the snapshot and send after socket bind.
        key = (event["tool"], event["sessionName"])
        if event["eventId"] not in recent and event["at"] >= snapshot_times.get(key, 0):
            status(event["sessionName"], event["tool"], event["phase"], record=public_record(event), since=event.get("since"))
        return
    if not isinstance(event, list):
        return
    if len(event) == 3 and all(isinstance(field, str) for field in event):
        status(*event)
    elif (len(event) == 4 and isinstance(event[0], str) and event[1] == "codex"
          and event[2] in ("idle", "keepalive", "resumed", "spinning") and type(event[3]) in (int, float)):
        status(*event)
    elif len(event) == 4:
        token, phase, submit, panes = event
        if not isinstance(token, str) or not isinstance(phase, str) or not isinstance(panes, list):
            return
        if not all(isinstance(row, list) and len(row) == 4 and isinstance(row[0], str)
                   and isinstance(row[1], str) for row in panes):
            return
        for name in codex_sessions(token, phase, submit, panes):
            status(name, "codex", phase)


def verified_hook(tool, expected):
    script = Path(tool + ".py")
    if script.is_symlink() or not script.is_file():
        return
    with script.open("rb") as f:
        source = f.read(65537).replace(b"\r\n", b"\n")
    if digest(source) != expected:
        return
    hook = {"__name__": "nohop_hook", "__file__": str(script.absolute())}
    exec(source, hook)
    return hook


def recover_turns(expected, initial=False):
    try:
        hook = verified_hook("codex", expected)
        if not hook:
            return
        if initial:
            hook["start_prompt_watch"]()
        sampled = time.monotonic()
        panes = list(hook["codex_panes"]())
        frames = {(pane, name): frame for pane, name, _, frame, _ in panes if frame}
        busy = {name for _, name in frames}
        prompts = {name for _, name, _, _, prompt in panes if prompt}
        if initial:
            recovering.update(dict.fromkeys(busy - prompts, sampled))
            recovery_frames.clear()
            recovery_frames.update(frames)
            recovering_prompts.update(prompts)
            return {row[1] for row in panes} - prompts
        # Another device may already own the shared observer. In that case
        # it has notified the previous socket and will not repeat the prompt.
        for name in list(recovering_prompts):
            recovering_prompts.discard(name)
            if name in prompts:
                status(name, "codex", "waiting")
            elif name in busy:
                status(name, "codex", "running", sampled)
        for name in list(recovering):
            if name not in busy or name in prompts:
                del recovering[name]
                continue
            # Another device's observer may already have announced this
            # turn. Confirm movement independently on the same pane.
            if name not in running and not any(key[1] == name and key in recovery_frames
                                               and recovery_frames[key] != frame for key, frame in frames.items()):
                continue
            # Replaying a badge must not invalidate the observer's last spinner.
            running.setdefault(name, recovering[name])
            print(json.dumps([name, "codex", "running"]), flush=True)
    except (OSError, subprocess.SubprocessError):
        pass


def check_health():
    result = {}
    for tool in watched:
        item = integration_status(tool)
        result[tool] = item.get("issue") or ("ok" if item["enabled"] else "rules")
    return result


def initial_snapshot(expected, tmux):
    running.clear()
    turn_started.clear()
    waiting.clear()
    ended.clear()
    recovering.clear()
    recovering_prompts.clear()
    recent.clear()
    snapshot_times.clear()
    live = recover_turns(expected, initial=True) if tmux and "codex" in watched else None
    health = check_health()
    rows = []
    now = time.time()
    for tool in watched:
        try:
            hook = verified_hook(tool, expected)
            if not hook:
                continue
            active, results = hook["read_state"](tool)
            rows.extend(public_record(row) for row in results[-100:])
            if tool == "codex":
                for row in results:
                    name = row["sessionName"]
                    # The title may still show the final spinner while the
                    # terminal is painting an already committed result.
                    if name not in active and now - row["at"] / 1000 < 10:
                        recovering.pop(name, None)
                        recovering_prompts.discard(name)
                        ended[name] = time.monotonic()
            for name, row in active.items():
                age = max(0, now - row["at"] / 1000)
                # Slow PTY reattachment must not lose an active session. Old
                # Codex tasks require independent confirmation from tmux.
                if tool == "codex":
                    if live is not None and name not in live:
                        continue
                    if live is not None and not row.get("direct") and (name not in recovering or not row.get("thread")):
                        # A shared server may have missed Stop while offline.
                        # Its thread binding is for routing, not proof of work.
                        # Old unbound launcher records also need live movement.
                        continue
                    if name in recovering:
                        age = 0
                    if age >= stale_after:
                        continue
                    running[name] = recovering.get(name, time.monotonic() - age)
                elif age >= (86400 if row["phase"] in ("waiting", "background") else stale_after):
                    continue
                rows.append(public_record(row))
        except Exception:
            health[tool] = "storage"
    rows.sort(key=lambda row: row["at"])
    recent.update(row["eventId"] for row in rows)
    snapshot_times.update({(row["tool"], row["sessionName"]): row["at"] for row in rows})
    return {"snapshot": rows, "health": health}


def next_timeout():
    if not running:
        return None
    now = time.monotonic()
    for name, last in list(running.items()):
        if now - last >= stale_after:
            status(name, "codex", "idle")
    return max(0, min(running.values()) + stale_after - now) if running else None


def send_snapshot(first=False):
    snapshot = initial_snapshot(expected, backend == "tmux")
    if first:
        print("ready", flush=True)
    print(json.dumps(snapshot), flush=True)
    rechecks.clear()
    if recovering or recovering_prompts:
        started = time.monotonic()
        rechecks.extend(started + delay for delay in (1, 3, 9))
    return snapshot["health"]


def owns_socket(path, identity):
    try:
        return os.path.samestat(identity, os.stat(path, follow_symlinks=False))
    except OSError:
        return False


os.chdir(root)
os.umask(0o077)
expected, enabled, backend = sys.argv[1:4]
watched = set(enabled.split(",")) & configs.keys()
# Retain the older live/binding prefixes during mixed-version upgrades.
observe = backend == "tmux" and "codex" in watched
path = "watch-v2-live-t-state-" + ("panes-" if observe else "") + uuid.uuid4().hex + ".sock"
with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
    sock.bind(path)
    identity = os.stat(path)
    try:
        # The socket is bound first, so concurrent writes are either in the
        # snapshot or in the datagram queue. Signal ready after sampling tmux.
        health = send_snapshot(first=True)
        next_check = time.monotonic() + heartbeat
        while True:
            now = time.monotonic()
            if now >= next_check:
                if not owns_socket(path, identity):
                    break
                current = check_health()
                if any(health[t] != "ok" and current[t] == "ok" for t in watched):
                    # Reconcile after a script repair, including any turns that
                    # finished while the listener was running with a bad hook.
                    health = send_snapshot()
                else:
                    if observe and current["codex"] == "ok":
                        # Reacquire the shared lock if the observer exited.
                        try:
                            hook = verified_hook("codex", expected)
                            if hook:
                                hook["start_prompt_watch"]()
                        except OSError:
                            current["codex"] = "runtime"
                    health = current
                    print(json.dumps({"health": health}), flush=True)
                next_check = now + heartbeat
            if rechecks and now >= rechecks[0]:
                rechecks.pop(0)
                recover_turns(expected)
                if not rechecks:
                    recovering.clear()
                    recovery_frames.clear()
                    recovering_prompts.clear()
            timeout = next_timeout()
            wake_at = min(next_check, rechecks[0]) if rechecks else next_check
            delay = max(0, wake_at - time.monotonic())
            timeout = delay if timeout is None else min(delay, timeout)
            inputs, _, _ = select.select([sock, sys.stdin], [], [], timeout)
            if sys.stdin in inputs:
                break
            if not inputs:
                continue
            try:
                dispatch(sock.recv(65536))
            except (ValueError, KeyError, TypeError, RecursionError):
                continue
    finally:
        if owns_socket(path, identity):
            os.unlink(path)
