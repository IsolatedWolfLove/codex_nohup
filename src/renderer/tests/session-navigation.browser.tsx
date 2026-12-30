import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { AIPhase, TerminalEvent } from '../../shared/contracts';
import { App } from '../src/App';
import { desktop } from '../src/desktop-api';
import { labelKey } from '../src/session-labels';
import { workspaceKey } from '../src/workspace';

export async function runSessionNavigationTests() {
  const original = { ...desktop };
  const runtime = window.runtime;
  const servers = ['first', 'second'].map(connectionId =>
    ({ connectionId, host: connectionId, port: 22, authMethod: 'auto' as const, username: 'user' }));
  const info = (connectionId: string) =>
    ({ connectionId, host: connectionId, backend: 'tmux' as const, platform: 'linux' as const, serverIdentity: 'fixture-' + connectionId });
  const keys = [workspaceKey, ...servers.map(s => labelKey(s, info(s.connectionId)))];
  const saved = keys.map(key => localStorage.getItem(key));
  const mount = document.body.appendChild(document.createElement('div'));
  let root = createRoot(mount);
  const find = (selector: string) => mount.querySelector<HTMLElement>(selector);
  const click = (selector: string) => flushSync(() => find(selector)!.click());
  const frame = () => new Promise(requestAnimationFrame);
  const wait = async (done: () => boolean, reason: string) => {
    for (let i = 0; i < 90 && !done(); i++) await frame();
    if (!done()) throw Error(reason);
  };
  const active = () => find('.terminal-tab.active .tab-select')?.title;
  const shortcut = (options: KeyboardEventInit = {}, target: EventTarget = document.activeElement ?? window) => {
    const event = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, cancelable: true, bubbles: true, ...options });
    flushSync(() => target.dispatchEvent(event));
    return event.defaultPrevented;
  };
  const listeners = new Set<(event: TerminalEvent) => void>();
  const ai = (terminalId: string, phase: AIPhase) => flushSync(() => listeners.forEach(listener =>
    listener({ type: 'ai', terminalId, connectionId: terminalId.split(':')[0], tool: 'codex', phase })));
  const names = ['work', 'log'];
  const jump = { key: 'J', code: 'KeyJ', shiftKey: true };
  const opened: string[] = [];
  try {
    window.runtime = { EventsOn: () => () => {} };
    desktop.appVersion = async () => 'fixture';
    desktop.checkForUpdate = async () => { throw Error('offline'); };
    desktop.configureAI = desktop.listSSHHosts = desktop.listSSHKeys = desktop.listPortForwards = async () => [];
    desktop.connect = async input => info(input.connectionId);
    desktop.listSessions = async () => names.map(name => ({ name, backend: 'tmux', attached: true }));
    desktop.openSession = async ({ connectionId, name, existingOnly }) => {
      if (!existingOnly || !names.includes(name)) throw Error('A label must never replace the real session name');
      const terminalId = connectionId + ':' + name;
      opened.push(terminalId);
      return { terminalId, sessionName: name, backend: 'tmux' };
    };
    desktop.onTerminalEvent = listener => { listeners.add(listener); return () => listeners.delete(listener); };
    desktop.notifyTerminal = desktop.setTerminalBackground = desktop.closeTerminal = desktop.readyTerminalView = desktop.resizeTerminal = async () => {};
    desktop.terminalDirectory = async () => '/tmp';
    desktop.getTerminalScrollState = async () => ({ lines: 0, position: 0, rows: 24 });
    keys.forEach(key => localStorage.removeItem(key));
    localStorage.setItem(workspaceKey, JSON.stringify({ servers, selected: 'first', active: 'first:work',
      tabs: ['first:work', 'first:log', 'second:work'].map(key => {
        const [connectionId, name] = key.split(':');
        return { key, connectionId, name, cwd: '' };
      }) }));
    flushSync(() => root.render(<App/>));
    // Mock SSH calls resolve before the lazy terminal views and their focus
    // handlers mount. Send keydown to a real focused xterm after restoration.
    await wait(() => opened.length === 3 && !!find('.terminal-pane.focused .xterm-helper-textarea'),
      'Failed to restore test workspace');
    click('.tab-select[title="first · log"]');
    click('.tab-select[title="second · work"]');
    await wait(() => active() === 'second · work' && !!find('.terminal-pane.focused .xterm-helper-textarea:focus'),
      'Second host did not receive focus');
    if (!shortcut() || active() !== 'first · log') throw Error('First Ctrl+Tab landed on ' + active());
    if (!shortcut({ repeat: true }) || active() !== 'first · log') throw Error('Repeated Ctrl+Tab landed on ' + active());
    if (!shortcut() || active() !== 'second · work') throw Error('Ctrl+Tab returned to ' + active());
    // xterm itself consumes unmodified Tab for shell completion. Check only
    // the workspace capture handler when asserting it leaves these keys alone.
    if (shortcut({ isComposing: true }, window) || shortcut({ ctrlKey: false }, window)) {
      throw Error('The workspace intercepted ordinary Tab/IME');
    }
    ai('first:work', 'waiting');
    if (!find('.island-notice') || !find('.feed-bell b')) throw Error('Missing pending alert');
    ai('first:work', 'running');
    if (find('.island-notice, .island-waiting, .feed-bell b')) throw Error('Resumed prompt left stale toast or unread count');
    ai('first:work', 'waiting'); ai('first:log', 'waiting'); ai('second:work', 'waiting');
    if (find('.island-waiting')?.textContent !== '3 个等待确认') throw Error('Count all waiting sessions across servers');
    click('.feed-bell');
    if (shortcut(jump, window) || !active()?.startsWith('second · work')) throw Error('AI jump escaped the notification dialog');
    click('.feed-title button');
    if (find('.feed-bell b, .island-notice, .feed-list .unread') || mount.querySelectorAll('.feed-list > button').length !== 4 ||
        find('.island-waiting')?.textContent !== '3 个等待确认') throw Error('Mark all read cleared history or live prompts');
    click('dialog [aria-label="关闭"]');
    for (const title of ['first · work', 'first · log', 'second · work', 'first · work']) {
      click('.island-waiting');
      if (!active()?.startsWith(title) || find('.live-island.expanded') || find('.island-waiting')?.textContent !== '3 个等待确认') {
        throw Error('Waiting AI button did not cycle to ' + title + ' or reading cleared a live wait');
      }
    }
    ai('first:log', 'running');
    if (!shortcut(jump) || !shortcut({ ...jump, repeat: true })) throw Error('AI jump leaked into the terminal');
    if (!active()?.startsWith('second · work') || find('.island-waiting')?.textContent !== '2 个等待确认') {
      throw Error('Resumed sessions must leave the waiting queue');
    }
    ai('second:work', 'done'); ai('first:work', 'cancelled');
    if (find('.island-waiting') || !shortcut(jump) || !active()?.startsWith('second · work')) throw Error('Empty AI queue changed focus or sent a line feed');
    shortcut();
    click('.terminal-tab.active [aria-label="标签命名与分组"]');
    if (shortcut() || !active()?.startsWith('first · work')) throw Error('A dialog must block tab switching');
    const input = find('.tab-editor input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '模型调试');
    flushSync(() => input.dispatchEvent(new Event('input', { bubbles: true })));
    click('.tab-editor .primary');
    click('[aria-label="关闭标签 模型调试"]');
    await wait(() => find('.session-card strong')?.textContent === '模型调试', 'Closing a tab lost its label');
    if (find('.tab-select[title^="second · 模型调试"]')) throw Error('Label crossed to another host');
    root.unmount(); root = createRoot(mount);
    let nativePrevious!: () => void;
    window.runtime = { nativeCtrlTab: true, EventsOn(name, callback) {
      if (name === 'workspace:previous-tab') nativePrevious = () => flushSync(() => callback(undefined));
      return () => {};
    } };
    flushSync(() => root.render(<App/>));
    await wait(() => find('.session-card strong')?.textContent === '模型调试', 'Session label missing after restart');
    const before = active();
    shortcut();
    if (active() !== before) throw Error('Native Ctrl+Tab also fired the DOM handler');
    nativePrevious();
    if (!active()?.startsWith('second · work')) throw Error('Native Ctrl+Tab did not change hosts');
    nativePrevious();
    if (active() !== before) throw Error('Second native Ctrl+Tab did not return to the last tab');
    flushSync(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', ctrlKey: true, shiftKey: true })));
    const search = find('.session-switcher input')!;
    nativePrevious();
    if (active() !== before) throw Error('Native Ctrl+Tab escaped the open switcher');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '模型');
    flushSync(() => search.dispatchEvent(new Event('input', { bubbles: true })));
    await wait(() => !!find('.session-switcher [role=option]')?.textContent?.includes('模型调试'),
      'Search did not return the saved label after switching hosts');
    click('.session-switcher [role=option]');
    await wait(() => active() === 'first · 模型调试 · work', 'Label search could not reopen the original session');
    click('.terminal-tab.active [aria-label="标签命名与分组"]');
    click('.reset-label'); click('.tab-editor .primary');
    if (active() !== 'first · work' || localStorage.getItem(keys[1])) throw Error('Restore original name did not clear the saved label');
  } finally {
    root.unmount(); mount.remove(); window.runtime = runtime;
    Object.assign(desktop, original);
    keys.forEach((key, i) => saved[i] === null ? localStorage.removeItem(key) : localStorage.setItem(key, saved[i]!));
  }
}
