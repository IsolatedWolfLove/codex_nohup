"""Opt-in integration test. Uses two real Codex turns in a temporary directory."""
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
from unittest.mock import patch

import codex_queue as queue


FIRST = ('Call the shell twice sequentially. First run printf ONE. After receiving its result, '
         'run printf TWO in a separate tool call. Reply only FIRST_DONE.')
SECOND = 'Without tools reply only with the two strings printed by the previous shell calls, concatenated.'


def enqueue(text):
    subprocess.run([sys.executable, '-I', queue.__file__, 'test.db', 'add'],
                   input=text, text=True, check=True, timeout=10)


def main():
    events = []
    turn_ids = []

    class TraceServer(queue.Server):
        def send(self, **data):
            if data.get('method') == 'turn/start':
                events.append('submit')
            super().send(**data)

        def call(self, method, **params):
            result = super().call(method, **params)
            if method == 'thread/read':
                events.append(result['thread']['status']['type'])
            return result

        def receive(self):
            event = super().receive()
            params = event.get('params', {})
            if not params.get('threadId') or params['threadId'] != getattr(self, 'thread', None):
                return event
            method = event.get('method')
            if method in ('item/started', 'item/completed') and params['item']['type'] == 'commandExecution':
                if method == 'item/started' and 'enqueue' not in events:
                    # Simulate adding the next task from another terminal during a tool call.
                    enqueue(SECOND)
                    events.append('enqueue')
                if method == 'item/completed':
                    events.append('tool-' + params['item']['status'])
            if method == 'turn/completed':
                turn_ids.append(params['turn']['id'])
                events.append('turn-' + params['turn']['status'])
            return event

    original = Path.cwd()
    signal.signal(signal.SIGALRM, queue.timeout)
    with tempfile.TemporaryDirectory() as directory, patch.object(queue, 'Server', TraceServer):
        try:
            os.chdir(directory)
            enqueue(FIRST)
            queue.main(['test.db', 'run', '--timeout', '180'])
        finally:
            os.chdir(original)
            print(events)
    expected = ['idle', 'submit', 'enqueue', 'tool-completed', 'tool-completed', 'turn-completed',
                'idle', 'submit', 'turn-completed']
    queue.check(events == expected and len(set(turn_ids)) == 2, 'Unexpected event order or turn ID')


if __name__ == '__main__':
    main()
