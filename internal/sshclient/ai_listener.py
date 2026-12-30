# One private listener per Nohop connection. Only [session, tool, phase]
# reaches the client. Bindings live here on the host, never on disk.
import json
import os
import select
import socket
import sys
import time
import uuid

bindings = {}
running = {}
waiting = set()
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


def status(name, tool, phase, observed_at=None):
    if tool == "codex" and phase != "test":
        now = time.monotonic()
        if observed_at is None:
            observed_at = now
        elif not 0 <= observed_at <= now:
            return
        # The shared observer can still be counting idle samples from a
        # previous turn. Its last spinner must belong to this running turn.
        if phase in ("idle", "keepalive"):
            if name not in running or observed_at < running[name]:
                return
            if phase == "keepalive":
                running[name] = observed_at
                return
        if phase == "resumed":
            # A previous question may have been dismissed and stopped
            # between samples. Don't resurrect it after a result or abort.
            if name not in waiting:
                return
            phase = "running"
        if phase == "idle":
            # Don't replace an explicit result, a question or a newer turn.
            if now - running[name] < 1.5:
                return
            for token, panes in list(bindings.items()):
                if name in panes.values():
                    remaining = {pane: session for pane, session in panes.items() if session != name}
                    if remaining:
                        bindings[token] = remaining
                    else:
                        del bindings[token]
        if phase == "waiting":
            waiting.add(name)
        else:
            waiting.discard(name)
        if phase == "running":
            running[name] = observed_at
        else:
            running.pop(name, None)
    print(json.dumps([name, tool, phase]), flush=True)


def dispatch(data):
    event = json.loads(data)
    if not isinstance(event, list):
        return
    if len(event) == 3 and all(isinstance(field, str) for field in event):
        status(*event)
    elif (len(event) == 4 and isinstance(event[0], str) and event[1] == "codex"
          and event[2] in ("idle", "keepalive", "resumed") and type(event[3]) in (int, float)):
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


def next_timeout():
    if not running:
        return None
    now = time.monotonic()
    for name, last in list(running.items()):
        if now - last >= stale_after:
            status(name, "codex", "idle")
    return min(running.values()) + stale_after - now if running else None


os.chdir(os.path.expanduser("~/.local/share/nohop-codex/hooks"))
os.umask(0o077)
# Advertise timestamp support while retaining the older live/binding prefixes.
path = "watch-v2-live-t-" + uuid.uuid4().hex + ".sock"
with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
    sock.bind(path)
    try:
        print("ready", flush=True)
        while True:
            inputs, _, _ = select.select([sock, sys.stdin], [], [], next_timeout())
            if sys.stdin in inputs:
                break
            if not inputs:
                continue
            try:
                dispatch(sock.recv(65536))
            except (ValueError, TypeError, RecursionError):
                continue
    finally:
        os.unlink(path)
