import { runConversationGroupTests } from './conversation-groups.browser';
import { runSessionCleanupTests } from './session-cleanup.browser';
import { runSessionNavigationTests } from './session-navigation.browser';
import { runTerminalResyncTest } from './terminal-resync.browser';
import { runFileConnectionTests } from './file-connections.browser';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { ConnectionProgress, SSHHost } from '../../shared/contracts';
import { ConnectionsPage } from '../src/ConnectionsPage';
import { WorkspaceStart } from '../src/SessionSwitcher';
import { desktop } from '../src/desktop-api';
import { usePendingConnections } from '../src/PendingConnections';
import { AppearanceProvider, AppearanceSettings, ThemePicker } from '../src/Appearance';
import { useWorkspace } from '../src/use-workspace';
import { workspaceKey } from '../src/workspace';
import { WorkspaceIsland } from '../src/LiveIsland';
import { TransferQueue, type Transfer } from '../src/transfers';

const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
function check(value: unknown, message: string) { if (!value) throw Error(message); }

export async function runConnectionTests() {
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  const { listSSHHosts, checkSSHHosts, addSSHHost, parseSSHCommand, connect, disconnect, onConnectionProgress } = desktop;
  const { listSessions, listPortForwards, onTerminalEvent, sampleResources, stopResources, openSession, closeTerminal, setTerminalBackground } = desktop;
  const savedWorkspace = localStorage.getItem(workspaceKey);
  const savedMode = localStorage.getItem('nohop.theme');
  const savedEffects = localStorage.getItem('nohop.buttonEffects');
  const savedSurface = localStorage.getItem('nohop.surface');
  const originalGlass = document.documentElement.hasAttribute('data-glass');
  const originalEffects = document.documentElement.hasAttribute('data-effects');
  const originalTheme = document.documentElement.dataset.theme;
  const hosts: SSHHost[] = [];
  const opened: string[] = [];
  const key = (name: string, composing = false) => document.activeElement!.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, isComposing: composing, bubbles: true, cancelable: true }));
  const input = (selector: string) => mount.querySelector<HTMLInputElement>(selector)!;
  const click = async (selector: string) => {
    mount.querySelector<HTMLButtonElement>(selector)!.click();
    await frame();
  };
  const submit = async (alias: string, action: string) => {
    input('[name=alias]').value = alias;
    input('[name=command]').value = 'ssh test@example.org';
    await click(`.host-form button[value="${action}"]`);
  };

  try {
    desktop.listSSHHosts = async () => [...hosts];
    let unreachable = false;
    desktop.checkSSHHosts = async aliases => Object.fromEntries(aliases.map(alias => [alias, unreachable && alias === 'dev'
      ? { latencyMs: 0, issue: '连接超时' } : { latencyMs: 18 }]));
    desktop.addSSHHost = async alias => {
      if (alias === 'invalid') throw Error('别名无效');
      hosts.push({ alias, host: 'example.org', port: 22 });
    };
    flushSync(() => root.render(<ConnectionsPage busy={false} message="" version="" actions={null}
      connectedAliases={new Set()} onLocal={() => {}} report={() => {}}
      connect={async item => { opened.push(item.alias ?? item.username + '@' + item.host + ':' + item.port); }}/>));
    await frame();
    await submit('invalid', 'connect');
    check(mount.querySelector('[role=alert]')?.textContent === '别名无效' && input('[name=alias]').value === 'invalid',
      'A failed save should keep the first-host form editable');
    await submit('dev', 'save');
    check(!opened.length && mount.querySelector('.host-card strong')?.textContent === 'dev',
      'Saving a host without connecting should update the host list');
    await click('.connect-title .primary');
    await submit('test', 'connect');
    check(opened.join() === 'test' && !mount.querySelector('dialog'), 'Only save-and-connect should open the new host');
    await click('.entry-points .primary');
    const temporary = input('.manual-form [name=command]');
    check(temporary && temporary === document.activeElement && !temporary.matches(':disabled') && input('[name=host]').matches(':disabled'),
      'Temporary connections should start in command mode');
    desktop.parseSSHCommand = async command => {
      if (command !== 'ssh -p 2222 temp@edge') throw Error('invalid command');
      return { connectionId: '', host: 'edge', port: 2222, username: 'temp', authMethod: 'auto' };
    };
    temporary.value = 'invalid';
    await click('.manual-form .primary');
    check(input('.manual-form [role=status]')?.textContent?.includes('invalid command'), 'Missing SSH parser feedback');
    temporary.value = 'ssh -p 2222 temp@edge';
    await click('.connect-mode button:last-child');
    check(temporary.matches(':disabled') && !input('[name=host]').matches(':disabled'), 'Manual entry was not accessible');
    await click('.connect-mode button:first-child');
    await click('.manual-form .primary');
    check(opened.pop() === 'temp@edge:2222' && hosts.length === 2 && !mount.querySelector('dialog'),
      'Temporary command should connect without saving a host');
    key('/');
    const search = input('.host-tools input');
    check(document.activeElement === search, 'Slash should focus host search');
    key('Enter');
    check(opened.length === 1, 'Ambiguous results should not connect');
    key('ArrowDown');
    key('ArrowRight');
    check(document.activeElement?.querySelector('strong')?.textContent === 'test', 'Arrows should move between host buttons');
    key('Escape');
    check(document.activeElement === search, 'Escape should return to search');

    unreachable = true;
    await click('.reload-hosts');
    for (let i = 0; i < 30 && !input('.host-item.offline'); i++) await frame();
    const card = input('.host-item.offline .host-card');
    check(card?.disabled && card.textContent?.includes('不可达') && getComputedStyle(card).filter.includes('grayscale'),
      'An unreachable saved host must be grey and disabled');
    const filter = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value);
      flushSync(() => search.dispatchEvent(new Event('input', { bubbles: true })));
    };
    search.focus();
    filter('dev');
    key('Enter');
    card.click();
    check(opened.length === 1, 'Neither Enter nor a click should start an unreachable connection');
    filter('');
    key('ArrowDown');
    check(document.activeElement?.querySelector('strong')?.textContent === 'test', 'Keyboard navigation must skip offline hosts');
    unreachable = false;
    await click('.reload-hosts');
    // Loading the host list and publishing its port checks are separate updates.
    for (let i = 0; i < 30 && mount.querySelectorAll('.host-latency').length < hosts.length; i++) await frame();
    check(!input('.host-item.offline') && !input('.host-card').disabled && input('.host-latency')?.textContent?.includes('18 ms'),
      'Refresh should re-enable a recovered host and show the port connection time');
    const inputData = { alias: 'dev', connectionId: 'dev', host: 'example.org', port: 22, username: 'test', authMethod: 'auto' as const };
    flushSync(() => root.render(<WorkspaceStart server={{ input: inputData,
      info: { connectionId: 'dev', host: 'example.org', platform: 'linux', backend: 'tmux' }, status: '已连接' }}
      sessions={['one', 'two'].map(name => ({ name, attached: false, backend: 'tmux' }))}
      refreshing={false} busy={false} create={() => {}} open={name => opened.push(name)} retry={() => {}}/>));
    input('.session-launcher input').focus();
    key('Enter', true);
    key('ArrowDown');
    await frame();
    key('Enter');
    check(opened.join() === 'test,two', 'Session navigation must ignore IME commits and open the selected row');
    const finish = new Map<string, () => void>();
    const cancelled: string[] = [];
    desktop.connect = input => new Promise(resolve => {
      finish.set(input.connectionId, () => resolve({ connectionId: input.connectionId, host: input.host, platform: 'linux', backend: 'tmux' }));
    });
    desktop.disconnect = async id => { cancelled.push(id); };
    let progress!: (event: ConnectionProgress) => void;
    desktop.onConnectionProgress = callback => { progress = callback; return () => {}; };
    let attempts!: ReturnType<typeof usePendingConnections>;
    function Pending() {
      attempts = usePendingConnections(message => { if (message) throw Error(message); });
      return <ConnectionsPage pending={attempts.pending} outcome={attempts.outcome} message="" version="" actions={null}
        connectedAliases={new Set()} onLocal={() => {}} report={() => {}}
        connect={async item => { await attempts.start(item); }}/>;
    }
    flushSync(() => root.render(<AppearanceProvider><ThemePicker/><AppearanceSettings/><Pending/></AppearanceProvider>));
    const setStyle = async (label: string, preset: string) => {
      const control = input('[aria-label="' + label + '"]');
      control.value = preset;
      control.dispatchEvent(new Event('change', { bubbles: true }));
      await frame();
    };
    await setStyle('按钮特效', 'enhanced');
    const animated = document.documentElement.hasAttribute('data-effects');
    await setStyle('页面材质', 'simple');
    check(!document.documentElement.hasAttribute('data-glass') && localStorage.getItem('nohop.surface') === 'simple' &&
      document.documentElement.hasAttribute('data-effects') === animated, 'A solid surface must keep the selected feedback mode');
    await setStyle('页面材质', 'glass');
    const glass = !matchMedia('(forced-colors: active), (prefers-reduced-transparency: reduce)').matches;
    check(document.documentElement.hasAttribute('data-glass') === glass, 'Glass must respect transparency preferences');
    await click('[title="白天"]');
    if (animated) check(input('[title="白天"]').hasAttribute('data-pulse'), 'Keyboard activation should start button feedback');
    check(document.documentElement.dataset.theme === 'light' && input('.theme-picker select').value === 'light',
      'Both theme controls must reflect the active preference');
    const tap = (selector: string, x: number) => input(selector).dispatchEvent(new MouseEvent('click',
      { bubbles: true, detail: 1, clientX: x, clientY: 50 }));
    tap('[title="白天"]', 40);
    if (animated) check(document.querySelector('.press-echo[aria-hidden=true]'), 'The ripple should ignore assistive technology');
    await setStyle('按钮特效', 'simple');
    check(document.documentElement.hasAttribute('data-glass') === glass && !document.querySelector('.press-echo'),
      'Disabling effects should remove pending ripples without changing the surface');
    await click('[title="黑暗"]');
    check(!document.documentElement.hasAttribute('data-effects') && !input('[data-pulse]') &&
      localStorage.getItem('nohop.buttonEffects') === 'simple', 'Simple mode must stop feedback, persist and leave buttons usable');
    await setStyle('按钮特效', 'enhanced');
    check(document.documentElement.dataset.theme === 'dark' && localStorage.getItem('nohop.theme') === 'dark',
      'A manual choice must apply and persist');
    await click('[title="跟随系统"]');
    check(document.documentElement.dataset.theme === (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
      'Auto follows the current system theme');

    const hostTop = () => input('.host-card').getBoundingClientRect().top;
    const beforeExpand = hostTop();
    await click('.island-toggle');
    check(input('.island-toggle').getAttribute('aria-expanded') === 'true' && hostTop() === beforeExpand,
      'Opening the island must not reflow the host list');
    await click('.island-actions button');
    check(document.activeElement === input('.host-tools input') && !input('.live-island.expanded'),
      'The search action must fold the island and move focus into host search');
    // Focusing the field can scroll it into view in a short viewport.
    const initialTop = hostTop();
    const slow = attempts.start(inputData);
    await frame();
    check(input('.connecting .loading-edge')?.getAttribute('aria-hidden') === 'true', 'Loading decoration must stay out of the accessibility tree');
    check(input('.host-card').disabled && input('.host-item .cancel-host') && !input('.pending-connections')
      && initialTop === hostTop(), 'A visible connection should provide inline cancellation without shifting any hosts');
    progress({ connectionId: 'dev', phase: 'auth', hop: 1, jumps: 2 });
    await new Promise(resolve => setTimeout(resolve, 220));
    await frame();
    check(input('.connection-progress [role=status]').textContent?.includes('跳板 1/2 · 身份验证')
      && input('.connection-progress [aria-current=step]').textContent === '跳板', 'The progress popup should identify the actual SSH hop');
    progress({ connectionId: 'dev', phase: 'handshake', hop: 0, jumps: 2 });
    progress({ connectionId: 'dev', phase: 'dial', hop: 2, jumps: 2 });
    await frame();
    check(input('.connection-progress [aria-current=step]').textContent === '握手', 'A late gateway event cannot rewind the destination');
    await click('[aria-label="收起连接进度"]');
    check(!input('.connection-progress') && input('.host-card').disabled && !cancelled.length, 'Hiding progress should not cancel SSH');
    await click('[aria-label="展开连接进度"]');
    check(input('.connection-progress [aria-current=step]').textContent === '握手', 'Reopening must preserve the current stage');
    input('.island-toggle').focus();
    key('Escape');
    await frame();
    check(!input('.live-island.expanded') && document.activeElement === input('.island-toggle'),
      'Escape should close the island and preserve keyboard focus');
    input('.host-tools input').focus();
    key('ArrowDown');
    check(document.activeElement === input('.cancel-host'), 'The inline cancel button should be keyboard accessible');
    key('ArrowRight');
    check(document.activeElement?.querySelector('strong')?.textContent === 'test', 'Navigation should continue past a pending host');
    await click('.filter-pins');
    check(!input('.cancel-host') && input('.pending-connections [aria-label="取消连接 dev"]'),
      'Filtering out a pending host should move its cancel action above the results');
    await click('.filter-pins');
    const duplicate = attempts.start({ ...inputData, alias: 'DEV', connectionId: 'duplicate' });
    const other = attempts.start({ ...inputData, alias: 'other', connectionId: 'other' });
    await frame();
    check(finish.size === 2 && !finish.has('duplicate') && !await duplicate, 'Only the matching host should be locked');
    await new Promise(resolve => setTimeout(resolve, 220));
    await frame();
    await click('[aria-label="查看下一条连接"]');
    check(input('.island-text strong').textContent === 'dev', 'The island should cycle between pending connections');
    await click('[aria-label="取消当前连接"]');
    check(cancelled.join() === 'dev' && attempts.pending.some(item => item.key === 'ssh:other'), 'Cancel must stop just one host');
    const retry = attempts.start({ ...inputData, connectionId: 'retry' });
    progress({ connectionId: 'retry', phase: 'dial', hop: 0, jumps: 0 });
    progress({ connectionId: 'dev', phase: 'probe', hop: 0, jumps: 0 });
    await frame();
    check(input('.host-action').textContent === '建立网络连接', 'Old connection events must not advance a retry');
    finish.get('dev')!();
    check(!await slow, 'A cancelled attempt may not install its late connection');
    finish.get('other')!();
    check((await other)?.select === false, 'A background result cannot steal focus');
    finish.get('retry')!();
    check((await retry)?.select === true, 'A late reply cannot clear a newer retry');
    await frame();
    check(input('.live-island').dataset.tone === 'success' && !input('.live-island.expanded'),
      'A completed connection should fold the island into a short confirmation');
    const background = attempts.start(inputData);
    attempts.stayHere();
    finish.get('dev')!();
    check((await background)?.select === false, 'Returning to the workspace keeps the current session active');

    // A successful retry can replace the button, and choosing a session
    // can replace the entire launcher, before the click reaches document.
    const launch = (online: boolean) => flushSync(() => root.render(<AppearanceProvider>
      <WorkspaceStart server={{ input: inputData, status: '', info: online
        ? { connectionId: 'dev', host: 'example.org', platform: 'linux', backend: 'tmux' } : null }}
        sessions={[{ name: 'dev', attached: false, backend: 'tmux' }]} refreshing={false} busy={false}
        create={() => {}} retry={() => launch(true)}
        open={() => flushSync(() => root.render(<AppearanceProvider><main/></AppearanceProvider>))}/>
    </AppearanceProvider>));
    launch(false);
    tap('.session-launcher .secondary', 80);
    check(input('.switch-results button') && !input('.session-launcher .secondary'), 'Retry must show the session list immediately');
    if (animated) check(document.querySelector<HTMLElement>('.press-echo')?.style.left === '80px', 'Retry ripple survives replacement');
    tap('.switch-results button', 100);
    check(!input('.session-launcher'), 'Session selection must not wait for an animation');
    if (animated) check(document.querySelectorAll('.press-echo').length === 1 &&
      document.querySelector<HTMLElement>('.press-echo')?.style.left === '100px', 'Only the latest ripple should survive navigation');

    const queue = new TransferQueue(desktop);
    const tasks: Transfer[] = [{ id: 'file', path: '/train.log', kind: 'download', state: 'running',
      server: { id: 'dev', name: 'dev', scope: 'dev' },
      progress: { requestId: 'file', stage: 'downloading', transferred: 5, total: 20, bytesPerSecond: 2048 } }];
    queue.snapshot = () => tasks;
    const toast = { id: 'train', key: 'train', title: 'dev · train', body: '等待确认', at: Date.now(), unread: true };
    const renderWorkspace = (notice?: typeof toast) => flushSync(() => root.render(
      <WorkspaceIsland pending={[]} server="dev" session="jobs" panes={2} online message="已连接"
        activity={{ toast: notice, open: id => opened.push(id) }} queue={queue}
        transfers={() => opened.push('transfers')} switchSession={() => {}} connect={() => {}}/>));
    renderWorkspace();
    check(input('.island-text').textContent?.includes('25%'), 'The compact island tracks active file progress');
    await click('.island-toggle');
    check(input('.island-info').textContent?.includes('2 分屏') && input('.island-file').textContent?.includes('2.0 KiB/s'),
      'The expanded workspace shows the pane count and file speed');
    await click('.island-file');
    check(opened.at(-1) === 'transfers' && !input('.live-island.expanded'), 'The file opens the transfer center');
    renderWorkspace(toast);
    check(input('.live-island').dataset.tone === 'alert', 'An AI notice takes priority over a running transfer');
    await click('.island-toggle');
    await click('.island-notice');
    check(opened.at(-1) === 'train' && !input('.live-island.expanded'), 'An alert should jump to its session');
    renderWorkspace();
    check(input('.live-island').dataset.tone === 'transfer', 'The transfer returns after reading a notice');
    const sampling: string[] = [];
    desktop.sampleResources = async (id, token) => {
      sampling.push(id + token);
      return { cpu: 23, memory: 100, available: 31, cores: 4, uptime: 0, load: [], swap: 0,
        swapFree: 0, read: null, write: null, disks: [], gpus: [], network: [] };
    };
    desktop.stopResources = async (id, token) => { sampling.push('stop:' + id + token); };
    flushSync(() => root.render(<WorkspaceIsland pending={[]} server="dev" serverId="dev" panes={1}
      monitor={() => {}} online message="已连接" activity={{ toast: undefined, open: () => {} }}
      queue={queue} transfers={() => {}} switchSession={() => {}} connect={() => {}}/>));
    await frame();
    check(!sampling.length, 'A compact island must not sample a host');
    await click('.island-toggle');
    for (let i = 0; i < 40 && !input('.island-metrics progress'); i++) await frame();
    check(input('.island-metrics')?.textContent?.includes('69%') && sampling.length === 1, 'Show current memory usage only while expanded');
    await click('.island-toggle');
    check(sampling[1] === 'stop:' + sampling[0], 'Folding releases the resource channel');
    // An error in one recovery job should never become a global message
    // that survives a successful retry or leaks into a different server.
    const problem = 'ssh: unexpected packet in response to channel open: <nil>';
    const reports: string[] = [];
    const offline = new Set(['dev', 'other']);
    const secondHost = { ...inputData, alias: 'other', connectionId: 'other' };
    localStorage.setItem(workspaceKey, JSON.stringify({ servers: [inputData, secondHost], tabs: [], selected: 'dev' }));
    desktop.connect = async ({ connectionId, host }) => {
      if (offline.has(connectionId)) throw Error(problem);
      return { connectionId, host, platform: 'linux', backend: 'tmux' };
    };
    desktop.listSessions = async () => [];
    desktop.listPortForwards = async () => [];
    let event!: Parameters<typeof desktop.onTerminalEvent>[0];
    desktop.onTerminalEvent = listener => { event = listener; return () => {}; };
    let workspace!: ReturnType<typeof useWorkspace>;
    const idle = new TransferQueue(desktop);
    const visibility: string[] = [];
    const detached = new Set<string>();
    desktop.setTerminalBackground = async (id, hidden) => { visibility.push(id + (hidden ? '-' : '+')); };
    function Recovery() {
      workspace = useWorkspace(message => reports.push(message), undefined, detached);
      const server = workspace.servers.find(s => s.input.connectionId === workspace.selected);
      return server ? <WorkspaceIsland pending={[]} server={server.input.host} panes={1}
        online={!!server.info} message={server.error || server.status} queue={idle} transfers={() => {}}
        activity={{ toast: undefined, open: () => {} }} switchSession={() => {}} connect={() => {}}/> : null;
    }
    flushSync(() => root.render(<Recovery/>));
    await frame();
    check(input('.island-text')?.textContent?.includes(problem) && !reports.length, 'Recovery errors must stay with the affected server');
    offline.delete('dev');
    workspace.recover(inputData);
    await frame();
    const recovered = workspace.servers.find(s => s.input.connectionId === 'dev')!;
    check(recovered.info && !recovered.error && input('.island-text').textContent?.includes('已连接') &&
      !input('.live-island').textContent?.includes(problem), 'A successful retry must immediately replace the old island error');
    check(workspace.servers.find(s => s.input.connectionId === 'other')?.error === problem,
      'Recovering the selected server must keep the background server error');
    workspace.setSessionError({ ...recovered.info! }, problem);
    await frame();
    check(!input('.live-island').textContent?.includes(problem), 'Ignore late failures from a previous connection with the same ID');

    flushSync(() => workspace.setTerminals([{ id: 'old', connectionId: 'dev', name: 'work', key: 'tab', backend: 'tmux', cwd: '' }]));
    flushSync(() => workspace.selectTab('tab'));
    flushSync(() => workspace.setLayout('rows'));
    flushSync(() => workspace.hidePane(workspace.focusedId));
    await workspace.undoClose(); await frame();
    check(workspace.panes.length === 2 && workspace.panes[0].key === 'tab', 'Undo restores an empty pane and keeps its sibling');
    desktop.openSession = async input => {
      check(input.name === 'work' && input.existingOnly === true, 'Undo may only reattach to an existing session');
      return { terminalId: 'restored', sessionName: input.name, backend: 'tmux' };
    };
    desktop.closeTerminal = async () => {};
    flushSync(() => workspace.closeTab('tab'));
    await workspace.undoClose(); await frame();
    check(workspace.panes[0].key === 'tab' && workspace.terminals[0]?.id === 'restored', 'Undo restores the terminal in its former slot');

    const closed: string[] = [];
    desktop.closeTerminal = async id => { closed.push(id); };
    desktop.listSessions = async () => [{ name: 'work', backend: 'tmux', windows: 1, attached: false }];
    flushSync(() => event({ type: 'exit', terminalId: 'restored' }));
    for (let i = 0; i < 40 && !workspace.sessions.length; i++) await frame();
    check(workspace.sessions[0]?.name === 'work' && workspace.terminals[0].ended && workspace.terminals[0].id === 'restored'
      && !closed.length, 'A detached but still listed session must keep its last output for copying');
    desktop.openSession = async input => {
      check(input.existingOnly && input.name === 'work', 'Retry only reattaches a listed session');
      return { terminalId: 'fresh', sessionName: 'work', backend: 'tmux' };
    };
    await workspace.retryTab(workspace.terminals[0]); await frame();
    flushSync(() => event({ type: 'exit', terminalId: 'restored' }));
    check(workspace.terminals[0].id === 'fresh' && !workspace.terminals[0].ended && closed.join() === 'restored',
      'Replay of the previous exit must not break the new PTY');
    visibility.length = 0;
    detached.add('window');
    const hiddenTab = { key: 'hidden', id: 'old-bg', name: 'build', backend: 'tmux', connectionId: 'dev', cwd: '' };
    flushSync(() => workspace.setTerminals(list => [...list, hiddenTab, { ...hiddenTab, key: 'window', id: 'floating', name: 'floating' }]));
    check(visibility.join() === 'old-bg-', 'Never idle a visible pane or an independent window');
    let opens = 0;
    desktop.openSession = async input => {
      opens++;
      check(input.existingOnly && input.name === 'build', 'A sleeping tab must never recreate a missing session');
      return { terminalId: 'new-bg', sessionName: 'build', backend: 'tmux' };
    };
    flushSync(() => event({ type: 'parked', terminalId: 'old-bg' }));
    await frame();
    check(!opens && workspace.terminals[1].parked, 'Sleeping should retain an idle tab without immediately reattaching');
    flushSync(() => workspace.selectTab('hidden', workspace.panes[1].id));
    await frame();
    check(opens === 1 && workspace.terminals[1].id === 'new-bg' && !workspace.terminals[1].parked
      && !visibility.includes('fresh-') && closed.includes('old-bg'), 'Resume in a second pane while protecting the first');
    flushSync(() => event({ type: 'parked', terminalId: 'old-bg' }));
    check(!workspace.terminals[1].parked && opens === 1, 'Ignore late park notifications for the retired terminal');
    flushSync(() => workspace.setLayout('single'));
    check(visibility.includes('fresh-'), 'Hiding a split pane starts its background timer');
    const one = { ...recovered.info!, connectionId: 'alpha', instanceId: 'first', serverIdentity: 'route' };
    const two = { ...one, connectionId: 'beta', instanceId: 'second' };
    desktop.disconnect = async () => {};
    flushSync(() => {
      workspace.addServer({ ...inputData, connectionId: 'alpha' }, one, false);
      workspace.addServer({ ...inputData, connectionId: 'beta' }, two, false);
    });
    check(workspace.forwardingConnection(two) === one, 'Share a single listener across duplicate routes');
    await workspace.removeServer('alpha'); await frame();
    check(workspace.forwardingConnection(two) === two, 'Transfer listener ownership on disconnect');
    // A second workspace must not write its saved tabs into the grouping fixture.
    flushSync(() => root.render(null));
    await runFileConnectionTests();
    await runTerminalResyncTest();
    await runSessionCleanupTests();
    await runConversationGroupTests();
    await runSessionNavigationTests();
    return ['SSH port availability, disabled cards, keyboard navigation and recovery on refresh', 'Sleep and reattach a hidden SSH tab, protecting split panes and detached windows', 'Remove confirmed remote session exits, including sleeping tabs and background hosts', 'Batch grouping across the launcher, sidebar and tab bar, collapsed by default', 'Rebuild a stalled terminal view without replaying input', 'SFTP reconnect invalidates old confirmations and preserves drafts', 'Retry an exited PTY and ignore stale exit events', 'Island resource sampling and cleanup on collapse', 'Undo pane removal and existing-session-only tab restore',
      'First-host save, retry, save-only, host keyboard navigation and session selection',
      'Temporary SSH command validation, switching to manual entry and connecting without saving',
      'Drag, cancel, keyboard reorder and restore sessions and groups',
      'Close other tabs from a background tab, expire hidden tabs and disable the timeout in settings',
      'Ctrl+Tab toggles recent sessions across hosts without consuming IME, repeats or dialog shortcuts',
      'Cycle through live AI prompts from the island and remove resolved prompts',
      'Jump by keyboard, retire resolved prompts, and mark all read without losing live waits',
      'Search and reopen a labelled session after restart without renaming the remote session',
      'Recover the first free default name after a remote exit and preserve manual edits during the check',
      'Shared theme preference and system appearance', 'Independent surface and button preferences, accessible connection effects',
      'Retry and session button feedback across instant navigation',
      'Inline host progress, keyboard navigation and cancellation while filtering',
      'SSH hop progress, stale events and non-blocking popup dismissal',
      'Island quick actions, keyboard dismissal, concurrent switching and success feedback',
      'Workspace island transfer progress, notification priority and session navigation',
      'Concurrent connections, cancellation, retry and background completion',
      'Per-server island error lifetime, successful recovery and stale error suppression'];
  } finally {
    root.unmount();
    mount.remove();
    Object.assign(desktop, { listSSHHosts, checkSSHHosts, addSSHHost, parseSSHCommand, connect, disconnect, onConnectionProgress, listSessions, listPortForwards, onTerminalEvent, sampleResources, stopResources, openSession, closeTerminal, setTerminalBackground });
    if (savedWorkspace === null) localStorage.removeItem(workspaceKey);
    else localStorage.setItem(workspaceKey, savedWorkspace);
    if (savedMode === null) localStorage.removeItem('nohop.theme');
    else localStorage.setItem('nohop.theme', savedMode);
    if (savedEffects === null) localStorage.removeItem('nohop.buttonEffects');
    else localStorage.setItem('nohop.buttonEffects', savedEffects);
    if (savedSurface === null) localStorage.removeItem('nohop.surface');
    else localStorage.setItem('nohop.surface', savedSurface);
    document.documentElement.toggleAttribute('data-glass', originalGlass);
    document.documentElement.toggleAttribute('data-effects', originalEffects);
    if (originalTheme) document.documentElement.dataset.theme = originalTheme;
    else delete document.documentElement.dataset.theme;
  }
}
