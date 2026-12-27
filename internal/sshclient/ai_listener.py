# One private listener per Nohop connection. Only [session, tool, phase]
# reaches the client. Bindings live here on the host, never on disk.
import json
import os
import select
import socket
import sys
import uuid

bindings = {}


def codex_sessions(token, phase, submit, panes):
    # A turn can enter a permission dialog or stop animating after submit.
    # Follow the same pane even when other terminals in this project start.
    live = {pane for pane, _, _, _ in panes}
    previous = bindings.pop(token, set()) & live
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
        bindings[token] = selected
    # Fan out ties, coalescing multiple panes of one tmux session.
    return {name for pane, name, _, _ in panes if pane in selected}


def dispatch(data):
    event = json.loads(data)
    if not isinstance(event, list):
        return
    if len(event) == 3 and all(isinstance(field, str) for field in event):
        print(json.dumps(event), flush=True)
    elif len(event) == 4:
        token, phase, submit, panes = event
        if not isinstance(token, str) or not isinstance(phase, str) or not isinstance(panes, list):
            return
        if not all(isinstance(row, list) and len(row) == 4 and isinstance(row[0], str)
                   and isinstance(row[1], str) for row in panes):
            return
        for name in codex_sessions(token, phase, submit, panes):
            print(json.dumps([name, "codex", phase]), flush=True)


os.chdir(os.path.expanduser("~/.local/share/nohop-codex/hooks"))
os.umask(0o077)
path = "watch-v2-" + uuid.uuid4().hex + ".sock"
with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
    sock.bind(path)
    try:
        print("ready", flush=True)
        while True:
            inputs, _, _ = select.select([sock, sys.stdin], [], [])
            if sys.stdin in inputs:
                break
            try:
                dispatch(sock.recv(65536))
            except (ValueError, TypeError, RecursionError):
                continue
    finally:
        os.unlink(path)
