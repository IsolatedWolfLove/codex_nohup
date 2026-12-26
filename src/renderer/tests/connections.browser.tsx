import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { ConnectionProgress, SSHHost } from '../../shared/contracts';
import { ConnectionsPage } from '../src/ConnectionsPage';
import { WorkspaceStart } from '../src/SessionSwitcher';
import { desktop } from '../src/desktop-api';
import { usePendingConnections } from '../src/PendingConnections';
import { AppearanceProvider, ButtonEffectsSetting, ThemePicker } from '../src/Appearance';
import { WorkspaceIsland } from '../src/LiveIsland';
import { TransferQueue, type Transfer } from '../src/transfers';

const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
function check(value: unknown, message: string) { if (!value) throw Error(message); }

export async function runConnectionTests() {
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  const { listSSHHosts, addSSHHost, connect, disconnect, onConnectionProgress } = desktop;
  const savedMode = localStorage.getItem('nohop.theme');
  const savedEffects = localStorage.getItem('nohop.buttonEffects');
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
    desktop.addSSHHost = async alias => {
      if (alias === 'invalid') throw Error('别名无效');
      hosts.push({ alias, host: 'example.org', port: 22 });
    };
    flushSync(() => root.render(<ConnectionsPage busy={false} message="" version="" actions={null}
      connectedAliases={new Set()} onLocal={() => {}} report={() => {}}
      connect={async item => { opened.push(item.alias!); }}/>));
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
    flushSync(() => root.render(<AppearanceProvider><ThemePicker/><ButtonEffectsSetting/><Pending/></AppearanceProvider>));
    const setEffects = async (preset: string) => {
      const control = input('[aria-label="按钮特效"]');
      control.value = preset;
      control.dispatchEvent(new Event('change', { bubbles: true }));
      await frame();
    };
    await setEffects('enhanced');
    const animated = document.documentElement.hasAttribute('data-effects');
    await click('[title="白天"]');
    if (animated) check(input('[title="白天"]').hasAttribute('data-pulse'), 'Keyboard activation should start button feedback');
    check(document.documentElement.dataset.theme === 'light' && input('.theme-picker select').value === 'light',
      'Both theme controls must reflect the active preference');
    await setEffects('simple');
    await click('[title="黑暗"]');
    check(!document.documentElement.hasAttribute('data-effects') && !input('[data-pulse]') &&
      localStorage.getItem('nohop.buttonEffects') === 'simple', 'Simple mode must stop feedback, persist and leave buttons usable');
    await setEffects('enhanced');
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
    return ['First-host save, retry, save-only, host keyboard navigation and session selection',
      'Shared theme preference and system appearance', 'Button feedback, simple mode and accessible connection effects',
      'Inline host progress, keyboard navigation and cancellation while filtering',
      'SSH hop progress, stale events and non-blocking popup dismissal',
      'Island quick actions, keyboard dismissal, concurrent switching and success feedback',
      'Workspace island transfer progress, notification priority and session navigation',
      'Concurrent connections, cancellation, retry and background completion'];
  } finally {
    root.unmount();
    mount.remove();
    Object.assign(desktop, { listSSHHosts, addSSHHost, connect, disconnect, onConnectionProgress });
    if (savedMode === null) localStorage.removeItem('nohop.theme');
    else localStorage.setItem('nohop.theme', savedMode);
    if (savedEffects === null) localStorage.removeItem('nohop.buttonEffects');
    else localStorage.setItem('nohop.buttonEffects', savedEffects);
    document.documentElement.toggleAttribute('data-effects', originalEffects);
    if (originalTheme) document.documentElement.dataset.theme = originalTheme;
    else delete document.documentElement.dataset.theme;
  }
}
