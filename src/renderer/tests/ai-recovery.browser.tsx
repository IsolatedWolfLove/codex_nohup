import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { AIStatus, ConnectionInfo, TerminalEvent } from '../../shared/contracts';
import { App } from '../src/App';
import { desktop } from '../src/desktop-api';
import { monitorKey } from '../src/ai-history';
import { workspaceKey } from '../src/workspace';

export async function runAIRecoveryTests() {
  const saved = { ...desktop };
  const runtime = window.runtime;
  const savedNative = window.nohopKeepAlive;
  const storage = new Map(Object.entries(localStorage));
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  const find = (selector: string) => mount.querySelector<HTMLElement>(selector);
  const count = (selector: string) => mount.querySelectorAll(selector).length;
  const click = (selector: string) => flushSync(() => find(selector)!.click());
  const wait = async (check: () => boolean, message: string) => {
    for (let i = 0; i < 90 && !check(); i++) await new Promise(requestAnimationFrame);
    if (!check()) throw Error(message);
  };
  const servers = ['alpha', 'beta'].map(connectionId => ({ connectionId, host: connectionId, port: 22, username: 'tester', authMethod: 'auto' as const }));
  const info = (connectionId: string, generation: number): ConnectionInfo => ({ connectionId, instanceId: 'login-' + generation,
    serverIdentity: 'verified-' + connectionId, host: connectionId, backend: 'tmux', platform: 'linux' });
  const listeners = new Set<(event: TerminalEvent) => void>();
  const send = (event: TerminalEvent) => flushSync(() => listeners.forEach(listener => listener(event)));
  const hook = (connectionId: string, phase: 'running' | 'waiting' | 'done', id?: string) => send({
    type: 'ai', connectionId, tool: 'codex', terminalId: connectionId + ':work1', phase, sessionName: 'work', eventId: id,
  });
  const snapshot = (generation: number, snapshot: AIStatus[]) => send({ type: 'ai-snapshot', connectionId: 'alpha', terminalId: '',
    instanceId: 'login-' + generation, health: { codex: 'ok', claude: 'ok' }, snapshot });
  const notifications: string[] = [];
  const opened: string[] = [];
  const probes: string[] = [];
  const online: boolean[] = [], switches: boolean[] = [];
  let status!: (payload: { enabled: boolean; state: string }) => void;
  let generation = 1;
  let reconnect!: () => void;
  let attached!: () => void;
  try {
    localStorage.clear();
    window.nohopKeepAlive = { setConnected: value => online.push(value), setEnabled: value => switches.push(value) };
    window.runtime = { EventsOn: (name, cb) => { if (name === 'ssh:keepalive') status = cb; return () => {}; } };
    desktop.appVersion = async () => 'fixture';
    desktop.checkForUpdate = async () => { throw Error('offline'); };
    desktop.listSSHHosts = desktop.listSSHKeys = desktop.listPortForwards = async () => [];
    desktop.connect = async ({ connectionId }) => {
      if (connectionId === 'alpha' && generation === 2) await new Promise<void>(resolve => { reconnect = resolve; });
      return info(connectionId, generation);
    };
    desktop.configureAI = async (handle, action) => {
      probes.push(handle + '/' + action);
      return [{ tool: 'codex', enabled: true, found: true }];
    };
    desktop.listSessions = async () => ['work', 'train', 'night'].map(name => ({ name, backend: 'tmux', attached: true }));
    desktop.openSession = async input => {
      if (!input.existingOnly) throw Error('Never recreate a missing session from an AI result');
      if (input.connectionId === 'alpha' && generation === 2) await new Promise<void>(resolve => { attached = resolve; });
      const terminalId = input.connectionId + ':' + input.name + generation;
      opened.push(terminalId);
      return { terminalId, sessionName: input.name, backend: 'tmux' };
    };
    desktop.onTerminalEvent = listener => { listeners.add(listener); return () => { listeners.delete(listener); }; };
    desktop.notifyTerminal = async id => { notifications.push(id); };
    desktop.setTerminalBackground = desktop.closeTerminal = desktop.readyTerminalView = desktop.resizeTerminal = async () => {};
    desktop.terminalDirectory = async () => '/tmp';
    desktop.getTerminalScrollState = async () => ({ lines: 0, position: 0, rows: 24 });
    localStorage.setItem(monitorKey({ input: servers[1], info: info('beta', 1), status: '' }), '1');
    localStorage.setItem(workspaceKey, JSON.stringify({ servers, selected: 'alpha', active: 'alpha-work',
      tabs: servers.map(({ connectionId }) => ({ connectionId, key: connectionId + '-work', name: 'work', cwd: '' })) }));
    flushSync(() => root.render(<App/>));
    await wait(() => probes.length === 2 && opened.length === 2 && count('.session-card') === 3, 'Cannot restore AI workspace');
    if (!probes.includes('alpha:login-1/discover') || !probes.includes('beta:login-1/sync')) throw Error('New device must discover existing Hooks read-only');
    snapshot(1, [{ eventId: 'a'.repeat(32), tool: 'codex', phase: 'running', sessionName: 'work', at: Date.now() }]);
    if (!find('.session-card .ai-working') || online.join(',') !== 'false,true' || switches.length) throw Error('No first-login running badge or unwanted service opt-in');
    click('.feed-bell'); click('dialog [data-guide="settings"]');
    const keepAlive = find('.settings.alerts input') as HTMLInputElement;
    if (keepAlive.checked || !keepAlive.parentElement?.textContent?.includes('SSH 后台保活')) throw Error('Keep-alive must default off');
    click('.settings.alerts input');
    flushSync(() => status({ enabled: false, state: 'permission' }));
    if (keepAlive.checked || !find('.settings.alerts')?.textContent?.includes('允许通知')) throw Error('Rejected notification permission must be actionable');
    click('.settings.alerts input');
    flushSync(() => status({ enabled: true, state: 'running' }));
    if (!keepAlive.checked || switches.join(',') !== 'true,true') throw Error('Keep-alive did not reflect native status');
    flushSync(() => status({ enabled: false, state: 'off' }));
    if (keepAlive.checked) throw Error('Stopping from the notification did not clear the setting');
    click('dialog [aria-label="关闭"]');
    hook('beta', 'waiting');
    if (!find('.session-card .ai-working') || !find('.island-waiting')) throw Error('Missing live signal');
    generation = 2;
    send({ type: 'disconnected', connectionId: 'alpha', terminalId: '' });
    if (!find('.session-card .ai-stale') || !find('.terminal-tab.active .ai-indicator.stale') ||
        find('.session-card .danger, .session-card .ai-working') || !find('.island-waiting')) throw Error('Unconfirmed status was discarded or leaked to another server');
    reconnect();
    await wait(() => probes.includes('alpha:login-2/sync') && !!attached, 'AI reconnection must bind the new login');
    const now = Date.now();
    const row = (n: number, phase: AIStatus['phase'], sessionName = 'work'): AIStatus => ({
      eventId: n.toString(16).padStart(32, '0'), tool: 'codex', phase, at: now - 86400000 + n * 1000, sessionName,
    });
    const rows = [row(1, 'done'), row(2, 'failed', 'night'), row(3, 'cancelled'), row(4, 'done'),
      { ...row(5, 'running'), at: now }, { ...row(6, 'waiting', 'train'), at: now, tool: 'claude' as const }];
    const before = notifications.length;
    snapshot(1, [row(8, 'done')]);
    if (!find('.session-card .ai-stale')) throw Error('Accepted an obsolete snapshot');
    snapshot(2, rows);
    if (find('.session-card .ai-stale') || !find('.session-card .ai-working')) throw Error('Snapshot should reconcile even before attachment');
    attached();
    await wait(() => opened.includes('alpha:work2') && !!find('.terminal-tab.active .ai-indicator.running'), 'New PTY lost the session state');
    snapshot(2, rows);
    if (notifications.length !== before || !find('.feed-bell b')) throw Error('Replayed events should be recorded quietly');
    send({ type: 'ai-health', connectionId: 'alpha', terminalId: '', instanceId: 'login-2', health: { codex: 'runtime', claude: 'ok' } });
    if (count('.session-card .ai-stale') !== 1 || find('.session-card .ai-working') || !find('.island-waiting')) {
      throw Error('A script failure must affect only its own live sessions');
    }
    snapshot(2, rows);
    if (find('.session-card .ai-stale, .hook-warning') || !find('.session-card .ai-working')) throw Error('Repaired hook did not restore the live badge');
    click('.feed-bell');
    if (count('.feed-list .offline-label') !== 4 || !find('.feed-list')?.textContent?.includes('已取消') ||
        !find('.feed-list')?.textContent?.includes('执行异常') || !find('.feed-list button:has(.offline-label) time')?.textContent?.includes('/')) {
      throw Error('Catch-up must preserve multiple turns, failures, cancellations and original timestamps');
    }
    click('dialog [aria-label="关闭"]');
    click('.island-toggle');
    if (count('.island-ai-row[data-phase="working"]') !== 1 || count('.island-ai-row[data-phase="waiting"]') !== 2 ||
        count('.island-ai-row[data-phase="done"]') !== 2 || count('.island-ai-row[data-phase="other"]') !== 2) {
      throw Error('Wrong AI task totals across servers');
    }
    click('.island-ai-counts [data-phase="done"]');
    if (count('.island-ai-row') !== 2 || !find('.island-ai-row')?.textContent?.includes('补报')) throw Error('Failed to filter completed tasks');
    click('.island-offline');
    if (count('.island-ai-row') !== 4 || find('.island-ai-row[data-phase="working"]')) throw Error('Catch-up filter included live turns');
    click('.island-ai-counts [data-phase="waiting"]');
    click('.island-ai-row[aria-label^="beta · work"]');
    if (find('.live-island.expanded') || !find('.terminal-tab.active .tab-select')?.title.startsWith('beta · work')) throw Error('Navigated to the wrong host');
    await wait(() => count('.session-card') === 3, 'Second host session list missing');
    send({ type: 'ai-offline', terminalId: '', connectionId: 'beta', instanceId: 'login-1' });
    if (find('.island-waiting') || !find('.session-card .ai-stale') || !find('.hook-warning')) throw Error('Stale prompts should not be offered as live input');
    send({ type: 'ai-health', terminalId: '', connectionId: 'beta', instanceId: 'login-1', health: { codex: 'modified' } });
    click('.island-toggle');
    if (!find('.island-hook-issue')?.textContent?.includes('脚本')) throw Error('Hook fault missing from the island');
    send({ type: 'ai-snapshot', connectionId: 'beta', terminalId: '', instanceId: 'login-1', health: { codex: 'ok' } });
    if (find('.session-card .ai-stale, .island-hook-issue, .hook-warning') || count('.island-ai-row[data-phase="done"]') !== 2) {
      throw Error('Empty snapshot must clear stale state without inventing a completion');
    }
    generation = 3;
    click('.island-ai-row[aria-label^="alpha · train"]');
    await wait(() => opened.includes('alpha:train3') && !!find('.terminal-tab.active .tab-select')?.title.startsWith('alpha · train'), 'Did not attach to unopened session on the original host');
    hook('beta', 'done', row(9, 'done').eventId);
    hook('beta', 'done', row(9, 'done').eventId);
    hook('beta', 'done', row(11, 'done').eventId);
    click('.island-toggle');
    if (count('.island-ai-row[data-phase="done"][aria-label^="beta · work"]') !== 2) throw Error('Quick outcomes must be deduplicated only by their IDs');
    flushSync(() => root.render(null));
    if (online.join(',') !== 'false,true,false') throw Error('Keep-alive must span individual reconnects and stop on teardown');
    flushSync(() => root.render(<App/>));
    await wait(() => probes.includes('alpha:login-3/sync') && probes.includes('beta:login-3/sync'), 'No listener after restart');
    snapshot(3, rows);
    send({ type: 'ai-snapshot', connectionId: 'beta', terminalId: '', instanceId: 'login-3', health: { codex: 'ok' }, snapshot: [row(9, 'done'), row(11, 'done')] });
    if (find('.feed-bell b')) throw Error('Received duplicate offline or live outcomes after restarting');
    snapshot(3, [...rows, row(10, 'done')]);
    if (find('.feed-bell b')?.textContent !== '1') throw Error('A new outcome was suppressed after restarting');
    return ['Stale session badges through SSH disconnect, absent PTY, new login and delayed reattach',
      'Fresh-device discovery restores a running session with no prior notification settings',
      'Opt-in SSH keep-alive, permission denial, notification stop, multi-host disconnect and shutdown',
      'Independent catch-up by server and event ID across restarts with no native notification flood',
      'Separate AI results, state filters, cross-server navigation and existing-only reattach from the island',
      'Listener and script health, stale approval suppression and authoritative empty snapshots',
      'Independent hook failure recovery and consecutive outcomes under the legacy debounce interval'];
  } finally {
    root.unmount(); mount.remove(); window.runtime = runtime; Object.assign(desktop, saved);
    window.nohopKeepAlive = savedNative;
    localStorage.clear();
    for (const [key, value] of storage) localStorage.setItem(key, value);
  }
}
