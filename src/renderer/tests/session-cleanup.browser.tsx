import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { PersistentSession, TerminalEvent } from '../../shared/contracts';
import { desktop } from '../src/desktop-api';
import { useWorkspace } from '../src/use-workspace';
import { readWorkspace, workspaceKey } from '../src/workspace';

export async function runSessionCleanupTests() {
  const original = { ...desktop };
  const saved = localStorage.getItem(workspaceKey);
  const now = Date.now;
  let time = now();
  const root = createRoot(document.createElement('div'));
  let receive!: (event: TerminalEvent) => void;
  let workspace!: ReturnType<typeof useWorkspace>;
  function Workspace() {
    workspace = useWorkspace(() => {});
    return null;
  }
  async function until(done: () => boolean, message: string) {
    for (let i = 0; i < 90 && !done(); i++) await new Promise(requestAnimationFrame);
    if (!done()) throw Error(message);
  }
  const tab = (key: string) => workspace.terminals.find(t => t.key === key);
  const heartbeat = (connectionId: string) => receive({ type: 'latency', connectionId, terminalId: '', latencyMs: 2 });
  const closed: string[] = [], checks: string[] = [];
  const live = new Set(['a-work', 'a-build', 'a-sleep', 'a-next', 'b-work', 'b-next']);
  const list = (id: string): PersistentSession[] => [...live].filter(key => key.startsWith(id[0] + '-'))
    .map(key => ({ name: key.slice(2), backend: 'tmux', attached: true }));
  try {
    Date.now = () => time;
    localStorage.setItem(workspaceKey, JSON.stringify({
      servers: ['a', 'b'].map(connectionId => ({ connectionId, host: connectionId, port: 22, username: 'test', authMethod: 'auto' })),
      selected: 'a', active: 'a-work',
      tabs: [...live, 'a-gone'].map(key => ({ key, connectionId: key[0], name: key.slice(2), cwd: '' })),
    }));
    let unavailable = false;
    desktop.onConnectionProgress = () => () => {};
    desktop.onTerminalEvent = listener => { receive = listener; return () => {}; };
    desktop.connect = async ({ connectionId, host }) => ({ connectionId, instanceId: 'login', host, backend: 'tmux', platform: 'linux' });
    desktop.listSessions = async (id, passive) => {
      if (passive) checks.push(id);
      if (unavailable) throw Error('SSH busy');
      return list(id);
    };
    desktop.setTerminalBackground = async () => {};
    desktop.closeTerminal = async id => { closed.push(id); };
    let opened = 0;
    desktop.openSession = async ({ name, connectionId, existingOnly }) => {
      if (!existingOnly || !live.has(connectionId + '-' + name)) throw Error('Unexpected session creation');
      return { terminalId: connectionId + ':' + ++opened, sessionName: name, backend: 'tmux' };
    };
    flushSync(() => root.render(<Workspace/>));
    await until(() => opened === 6 && workspace.terminals.length === 6 && !!tab('b-next')?.id,
      'Startup should discard a vanished saved tab without opening it');
    time += 70_000;
    heartbeat('a'); heartbeat('b');
    if (checks.length) throw Error('Healthy terminals triggered a session probe');

    const work = tab('a-work')!.id, build = tab('a-build')!.id;
    live.delete('a-work'); live.delete('a-build');
    flushSync(() => {
      receive({ type: 'exit', terminalId: work });
      receive({ type: 'exit', terminalId: build });
      receive({ type: 'exit', terminalId: work });
    });
    await until(() => !tab('a-work') && !tab('a-build'), 'Remote terminations left stale tabs');
    const persisted = readWorkspace(localStorage.getItem(workspaceKey));
    if (checks.join() !== 'a:login' || !closed.includes(work) || !closed.includes(build) || !tab('b-work') ||
        workspace.sessions.length !== 2 || workspace.activeId !== 'a-sleep' || workspace.undo || persisted?.tabs.length !== 4) {
      throw Error('Exits must share one listing and update the sidebar, focus and saved tabs on the right host');
    }

    unavailable = true;
    const other = tab('b-work')!.id;
    live.delete('b-work');
    flushSync(() => receive({ type: 'exit', terminalId: other }));
    await until(() => checks.length === 2, 'Missed an exit on a background server');
    if (!tab('b-work')?.ended || closed.includes(other)) throw Error('Failed probe removed a tab');
    unavailable = false;
    time += 6000;
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => !tab('b-work'), 'Returning to the foreground did not recheck an uncertain exit');
    if (workspace.selected !== 'a' || workspace.sessions.length !== 2 || !closed.includes(other)) throw Error('Background cleanup stole focus');

    const sleeping = tab('b-next')!.id;
    flushSync(() => receive({ type: 'parked', terminalId: sleeping }));
    live.delete('b-next');
    heartbeat('b');
    if (checks.length !== 3) throw Error('Sleeping checks ignored the recent listing');
    time += 60_000;
    heartbeat('b'); heartbeat('b');
    await until(() => !tab('b-next'), 'Sleeping tab survived a confirmed empty list');
    if (checks.join() !== 'a:login,b:login,b:login,b:login' || !closed.includes(sleeping) || opened !== 6) {
      throw Error('Sleeping checks overlapped or reopened a session');
    }

    const old = tab('a-next')!.id;
    let finish!: (sessions: PersistentSession[]) => void;
    desktop.listSessions = () => new Promise(resolve => { finish = resolve; });
    flushSync(() => receive({ type: 'parked', terminalId: old }));
    heartbeat('a');
    flushSync(() => workspace.selectTab('a-next'));
    await until(() => tab('a-next')?.id !== old, 'Could not resume the parked tab');
    finish([]);
    await new Promise(requestAnimationFrame);
    if (!tab('a-next')?.id || !tab('a-sleep')?.id || closed.includes(tab('a-next')!.id)) {
      throw Error('Old snapshot removed a replacement terminal or a healthy attachment');
    }

    // A refresh started before this exit cannot confirm the session's fate.
    const active = tab('a-next')!.id;
    const beforeExit = list('a');
    const waiting = workspace.refresh();
    live.delete('a-next');
    flushSync(() => receive({ type: 'exit', terminalId: active }));
    desktop.listSessions = async id => list(id);
    finish(beforeExit);
    await waiting;
    await until(() => !tab('a-next'), 'Exit during a refresh did not trigger a fresh check');
    if (workspace.sessions[0]?.name !== 'sleep' || workspace.activeId !== 'a-sleep') throw Error('Late refresh reintroduced a dead session');
    const idle = { key: 'hidden', id: 'a:hidden', connectionId: 'a', name: 'hidden', group: 'jobs', backend: 'tmux', cwd: '' };
    flushSync(() => workspace.setTerminals(items => [...items, idle]));
    time += 29 * 60_000;
    flushSync(() => receive({ type: 'parked', terminalId: idle.id }));
    if (!tab(idle.key)?.parked) throw Error('Idle tab closed before the deadline');
    const probes = checks.length;
    time += 60_000;
    flushSync(() => workspace.setTerminals(items => [...items]));
    await until(() => !tab(idle.key), 'A sleeping tab missed its original 30 minute deadline');
    if (!closed.includes(idle.id) || workspace.groupFor('a', idle.name) !== 'jobs' || workspace.activeId !== 'a-sleep' ||
        checks.length !== probes || workspace.undo) throw Error('Automatic close must only release the hidden attachment');

    flushSync(() => { void workspace.closeTab('a-sleep'); });
    await workspace.refresh();
    await until(() => workspace.undo?.tab?.key === 'a-sleep', 'A detached session should still allow undo');
    live.delete('a-sleep');
    await workspace.refresh();
    await until(() => !workspace.undo, 'Undo remained available for a released session name');
  } finally {
    Date.now = now;
    root.unmount();
    Object.assign(desktop, original);
    if (saved === null) localStorage.removeItem(workspaceKey);
    else localStorage.setItem(workspaceKey, saved);
  }
}
