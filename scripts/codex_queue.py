"""Experimental Linux queue for a dedicated read-only Codex thread."""
import argparse
from contextlib import closing, contextmanager
import fcntl
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import uuid


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


class Server:
    """One private stdio connection. Only this worker submits turns to its thread."""

    turn_timeout = 3600

    def __enter__(self):
        self.process = subprocess.Popen(['codex', 'app-server', '--listen', 'stdio://'],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        return self

    def __exit__(self, *args):
        signal.alarm(0)
        p = self.process
        p.stdin.close()
        try:
            p.wait(timeout=5)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
        p.stdout.close()

    def send(self, **data):
        print(json.dumps(data), file=self.process.stdin, flush=True)

    def receive(self):
        line = self.process.stdout.readline()
        check(line, 'Codex disconnected')
        event = json.loads(line)
        check(not ('method' in event and 'id' in event), 'Codex needs user input or approval')
        if event.get('method') == 'thread/status/changed':
            status = event['params']['status']
            check(not status.get('activeFlags'), 'Codex waiting for input or approval')
            check(status['type'] != 'systemError', 'Codex thread error')
        return event

    def call(self, method, **params):
        request = str(uuid.uuid4())
        self.send(method=method, id=request, params=params)
        while True:
            event = self.receive()
            if event.get('id') == request:
                check('result' in event, method + ' rejected by Codex')
                return event['result']
            check(event.get('method') != 'turn/completed', 'Unexpected turn completion')

    def open(self, previous):
        signal.alarm(60)
        self.call('initialize', clientInfo=dict(name='nohop_queue', version='1'))
        self.send(method='initialized')
        options = dict(cwd=os.getcwd(), sandbox='read-only', approvalPolicy='on-request')
        if previous:
            result = self.call('thread/resume', threadId=previous, **options)
        else:
            result = self.call('thread/start', **options)
        self.thread = result['thread']['id']
        check(self.thread and (not previous or self.thread == previous), 'Thread mismatch')
        check(result['sandbox']['type'] == 'readOnly' and result['approvalPolicy'] == 'on-request',
              'Codex did not confirm read-only access with on-request approval')
        check(os.path.samefile(result['cwd'], os.getcwd()), 'Codex working directory mismatch')
        signal.alarm(0)
        return self.thread

    def turn(self, prompt):
        signal.alarm(self.turn_timeout)
        thread = self.call('thread/read', threadId=self.thread)['thread']
        check(thread['id'] == self.thread and thread['status']['type'] == 'idle', 'Thread is not idle')
        # turn/start can steer a busy thread. Never pass the next prompt to Codex
        # during an active turn, including via any native queue operation.
        turn = self.call('turn/start', threadId=self.thread,
                         input=[dict(type='text', text=prompt, text_elements=[])])['turn']
        check(turn.get('id'), 'Missing turn ID')
        answer = []
        while True:
            event = self.receive()
            params = event.get('params', {})
            if params.get('threadId') != self.thread:
                continue
            if event['method'] == 'item/completed' and params.get('turnId') == turn['id']:
                item = params['item']
                if item['type'] == 'agentMessage' and item.get('phase') in (None, 'final_answer'):
                    answer.append(item['text'])
            # Tool completion, progress messages and idle notifications do not
            # acknowledge this turn. Only its successful terminal event can.
            if event['method'] == 'turn/completed':
                result = params['turn']
                check(result['id'] == turn['id'] and result['status'] == 'completed'
                      and not result.get('error'), 'Turn interrupted, failed or mismatched')
                signal.alarm(0)
                return chr(10).join(answer)


def database(path):
    db = sqlite3.connect(path)
    with db:
        db.execute('CREATE TABLE IF NOT EXISTS queue(id INTEGER PRIMARY KEY, cwd, thread, paused)')
        db.execute('INSERT OR IGNORE INTO queue VALUES(1,?,NULL,1)', (os.getcwd(),))
        db.execute('CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY AUTOINCREMENT, pos, prompt, state, answer)')
    return db


def run(db, turn_timeout=3600):
    cwd, thread = db.execute('SELECT cwd,thread FROM queue').fetchone()
    check(cwd == os.getcwd(), 'Run from the original working directory')
    check(not db.execute("SELECT 1 FROM tasks WHERE state IN ('review','running')").fetchone(),
          'Review uncertain task before continuing')
    if not db.execute("SELECT 1 FROM tasks WHERE state='pending'").fetchone():
        return
    with db:
        db.execute('UPDATE queue SET paused=0')
    with Server() as server:
        server.turn_timeout = turn_timeout
        thread = server.open(thread)
        with db:
            db.execute('UPDATE queue SET thread=?', (thread,))
        print('thread', thread, flush=True)
        while True:
            with db:
                db.execute('BEGIN IMMEDIATE')
                task = db.execute("SELECT id,prompt FROM tasks WHERE state='pending' "
                                  "AND (SELECT paused FROM queue)=0 ORDER BY pos LIMIT 1").fetchone()
                if not task:
                    return
                # Reserve before sending. Even a hard crash must never replay this task.
                db.execute("UPDATE tasks SET state='running' WHERE id=?", (task[0],))
            print('running', task[0], flush=True)
            try:
                answer = server.turn(task[1])
            except BaseException:
                with db:
                    db.execute("UPDATE tasks SET state='review' WHERE id=?", (task[0],))
                raise
            with db:
                db.execute("UPDATE tasks SET state='done',answer=? WHERE id=?", (answer, task[0]))
            print(json.dumps(answer, ensure_ascii=False), flush=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('queue', type=Path, help='private SQLite file for one conversation')
    sub = parser.add_subparsers(dest='command', required=True)
    for command in ['run', 'pause', 'list', 'add', 'edit', 'cancel', 'skip', 'order']:
        action = sub.add_parser(command)
        if command == 'run':
            action.add_argument('--timeout', type=int, default=3600,
                                help='maximum seconds per turn (default 3600, 0 disables timeout)')
        if command in ('edit', 'cancel', 'skip'):
            action.add_argument('id', type=int)
        if command == 'order':
            action.add_argument('ids', type=int, nargs='+')
    args = parser.parse_args(argv)
    if args.command == 'run' and args.timeout < 0:
        parser.error('--timeout must be non-negative')
    os.umask(0o077)
    with closing(database(args.queue)) as db, worker_lock(db, args):
        execute(db, args)


@contextmanager
def worker_lock(db, args):
    if args.command not in ('run', 'skip', 'list'):
        yield
        return
    with open(str(args.queue.resolve()) + '.lock', 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            check(args.command == 'list', 'Queue already running')
        else:
            # The previous worker may have died without recording its outcome.
            with db:
                db.execute("UPDATE tasks SET state='review' WHERE state='running'")
                db.execute('UPDATE queue SET paused=1')
        yield


def execute(db, args):
    cmd = args.command
    if cmd == 'run':
        try:
            run(db, args.timeout)
        finally:
            with db:
                db.execute('UPDATE queue SET paused=1')
        return
    if cmd in ('add', 'edit'):
        prompt = sys.stdin.read()
        check(prompt.strip(), 'Empty prompt')
    with db:
        db.execute('BEGIN IMMEDIATE')
        if cmd == 'list':
            print('cwd, thread, paused', db.execute('SELECT cwd,thread,paused FROM queue').fetchone())
            for row in db.execute('SELECT id,state,prompt,answer FROM tasks ORDER BY pos'):
                print(json.dumps(row, ensure_ascii=False))
        elif cmd == 'add':
            db.execute("INSERT INTO tasks(pos,prompt,state) SELECT coalesce(max(pos),0)+1,?,'pending' FROM tasks", (prompt,))
        elif cmd == 'pause':
            db.execute('UPDATE queue SET paused=1')
        elif cmd == 'order':
            rows = db.execute("SELECT id,pos FROM tasks WHERE state='pending' ORDER BY pos").fetchall()
            check(sorted(args.ids) == sorted(i for i, _ in rows), 'Supply each pending ID once')
            db.executemany('UPDATE tasks SET pos=? WHERE id=?', zip([p for _, p in rows], args.ids))
        else:
            if cmd == 'edit':
                result = db.execute("UPDATE tasks SET prompt=? WHERE id=? AND state='pending'", (prompt, args.id))
            else:
                state = 'review' if cmd == 'skip' else 'pending'
                result = db.execute("UPDATE tasks SET state='skipped' WHERE id=? AND state=?", (args.id, state))
            check(result.rowcount == 1, 'Task missing or wrong state')


def timeout(*args):
    raise TimeoutError('Codex timed out')


if __name__ == '__main__':
    signal.signal(signal.SIGALRM, timeout)
    try:
        main()
    except (OSError, RuntimeError, sqlite3.Error, ValueError, KeyError) as error:
        sys.exit(str(error))
