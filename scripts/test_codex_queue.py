import io
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import codex_queue as queue


class QueueTest(unittest.TestCase):
    def setUp(self):
        self.db = queue.database(':memory:')
        self.addCleanup(self.db.close)
        self.addCleanup(signal.alarm, 0)
        with self.db:
            self.db.executemany("INSERT INTO tasks(pos,prompt,state) VALUES(?,?,'pending')",
                                [(1, 'first'), (2, 'second')])

    def states(self):
        return [s for s, in self.db.execute('SELECT state FROM tasks ORDER BY pos')]

    def test_pause_after_current(self):
        with patch.object(queue, 'Server') as server:
            worker = server.return_value.__enter__.return_value
            worker.open.return_value = 'thread'

            def pause(prompt):
                with self.db:
                    self.db.execute('UPDATE queue SET paused=1')
                return 'ok'

            worker.turn.side_effect = pause
            queue.run(self.db)
            self.assertEqual(self.states(), ['done', 'pending'])
            queue.run(self.db)
            worker.open.assert_called_with('thread')
            self.assertEqual(self.states(), ['done', 'done'])

    def test_disconnect_blocks_replay(self):
        with patch.object(queue, 'Server') as server:
            worker = server.return_value.__enter__.return_value
            worker.open.return_value = 'thread'
            worker.turn.side_effect = RuntimeError('disconnect')
            with self.assertRaisesRegex(RuntimeError, 'disconnect'):
                queue.run(self.db)
            with self.assertRaisesRegex(RuntimeError, 'Review'):
                queue.run(self.db)
            worker.turn.assert_called_once_with('first')
            self.assertEqual(self.states(), ['review', 'pending'])

    def test_tools_and_progress_do_not_release_next_task(self):
        events = []
        server = queue.Server()
        server.thread = 'test'

        def call(method, **params):
            if method == 'thread/read':
                return dict(thread=dict(id='test', status=dict(type='idle')))
            self.assertEqual(method, 'turn/start')
            events.append(params['input'][0]['text'])
            return dict(turn=dict(id=events[-1]))

        def receive():
            for kind in ('commandExecution', 'agentMessage', 'commandExecution'):
                events.append(kind)
                self.assertEqual(self.states(), ['running', 'pending'])
                yield dict(method='item/completed', params=dict(threadId='test', turnId='first',
                           item=dict(type=kind, text='progress')))
            for task in ('first', 'second'):
                events.append('completed')
                yield dict(method='turn/completed', params=dict(threadId='test', turn=dict(id=task, status='completed')))

        server.open = Mock(return_value='test')
        server.call = call
        server.receive = Mock(side_effect=receive())
        with patch.object(queue, 'Server') as factory:
            factory.return_value.__enter__.return_value = server
            queue.run(self.db)
        self.assertEqual(events, ['first', 'commandExecution', 'agentMessage', 'commandExecution',
                                  'completed', 'second', 'completed'])

    def test_stop_conditions(self):
        def completion(status, ident='current'):
            return dict(method='turn/completed', params=dict(threadId='thread', turn=dict(id=ident, status=status)))

        for event in [completion('failed'), completion('interrupted'), completion('completed', 'wrong'),
                      dict(method='item/commandExecution/requestApproval', id=42),
                      dict(method='thread/status/changed', params=dict(status=dict(type='systemError'))),
                      dict(method='thread/status/changed', params=dict(status=dict(type='active', activeFlags=['waitingOnUserInput']))),
                      None]:
            with self.subTest(event=event):
                server = queue.Server()
                server.thread = 'thread'
                server.process = Mock(stdout=io.StringIO(json.dumps(event) if event else ''))
                server.call = Mock(side_effect=[dict(thread=dict(id='thread', status=dict(type='idle'))), dict(turn=dict(id='current'))])
                with self.assertRaises(RuntimeError):
                    server.turn('first')

    def test_busy_thread_never_receives_a_prompt(self):
        server = queue.Server()
        server.thread = 'test'
        server.call = Mock(return_value=dict(thread=dict(id='test', status=dict(type='active'))))
        with self.assertRaisesRegex(RuntimeError, 'not idle'):
            server.turn('do not send')
        server.call.assert_called_once_with('thread/read', threadId='test')


class QueueCommandsTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'test.db'
        self.script = Path(queue.__file__).resolve()
        # These tests never need the Codex executable.
        self.env = dict(os.environ, PATH='')
        self.command('add', text='one')
        self.command('add', text='two')

    def command(self, *args, text='', fail=False):
        result = subprocess.run([sys.executable, '-I', self.script, self.path, *args], cwd=self.path.parent,
                                env=self.env, timeout=5, input=text, text=True, capture_output=True)
        self.assertEqual(result.returncode != 0, fail, result.stderr)
        return result.stderr if fail else result.stdout

    def rows(self):
        return [json.loads(row) for row in self.command('list').splitlines()[1:]]

    def test_edit_order_and_cancel(self):
        self.command('order', '2', '2', fail=True)
        self.command('order', '2', '1')
        self.command('edit', '2', text='line one\nline two')
        self.command('cancel', '1')
        self.command('edit', '1', text='unexpected', fail=True)
        self.assertEqual(self.rows(), [[2, 'pending', 'line one\nline two', None], [1, 'skipped', 'one', None]])
        self.assertEqual(self.path.stat().st_mode & 0o077, 0)

    def test_worker_lock_and_crash(self):
        # Simulate a worker exiting mid-turn without running finally blocks.
        worker = '''
import os, sys
import codex_queue as queue
class Fake(queue.Server):
    def __enter__(self): return self
    def open(self, previous): return 'test'
    def turn(self, prompt):
        sys.stdin.readline()
        os._exit(17)
queue.Server = Fake
os.chdir(os.path.dirname(sys.argv[1]))
queue.main([sys.argv[1], 'run'])
'''
        with subprocess.Popen([sys.executable, '-B', '-c', worker, self.path], env=self.env,
                              cwd=self.script.parent, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
            try:
                self.assertEqual(proc.stdout.readline().strip(), 'thread test')
                self.assertEqual(proc.stdout.readline().strip(), 'running 1')
                self.assertEqual(self.rows()[0][1], 'running')
                self.assertIn('already running', self.command('run', fail=True))
                self.assertIn('already running', self.command('skip', '1', fail=True))
            finally:
                proc.communicate('exit\n', timeout=5)
        self.assertEqual(proc.returncode, 17)
        self.assertEqual([row[1] for row in self.rows()], ['review', 'pending'])
        self.assertIn('Review', self.command('run', fail=True))
        self.command('skip', '1')
        self.assertEqual([row[1] for row in self.rows()], ['skipped', 'pending'])


if __name__ == '__main__':
    unittest.main()
