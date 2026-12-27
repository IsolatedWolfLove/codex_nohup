import { useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { AIPhase, TerminalEvent } from '../../shared/contracts';
import { prefKey } from '../src/activity';
import { ActivityPanel } from '../src/ActivityPanel';
import { desktop } from '../src/desktop-api';
import { monitorKey, useActivity } from '../src/use-activity';
import { WorkspaceSidebar } from '../src/WorkspaceSidebar';

export async function runActivityTests() {
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  const { runtime } = window, { notifyTerminal, configureAI } = desktop;
  const savedPrefs = localStorage.getItem(prefKey);
  const effects = document.documentElement.hasAttribute('data-effects');
  const servers = ['dev', 'other'].map(connectionId => ({
    input: { connectionId, host: connectionId, port: 22, username: 'test', authMethod: 'auto' as const },
    info: { connectionId, host: connectionId, platform: 'linux' as const, backend: 'tmux' as const }, status: '已连接',
  }));
  const sessions = ['work', 'build'].map(name => ({ name, group: 'jobs', attached: true, backend: 'tmux' as const }));
  const key = monitorKey(servers[0]);
  const savedMonitor = localStorage.getItem(key);
  const tabs = servers.flatMap(({ input: { connectionId } }) => sessions.map(({ name, backend }) => {
    const id = connectionId + '-' + name;
    return { key: id, id, connectionId, name, backend, cwd: '' };
  }));
  const noop = () => {};
  let emit!: (event: TerminalEvent) => void;
  const send = (terminalId: string, phase: AIPhase) => flushSync(() => emit({
    type: 'ai', tool: 'codex', phase, terminalId, connectionId: tabs.find(tab => tab.id === terminalId)!.connectionId,
  }));
  function Sidebar({ folded = false }: { folded?: boolean }) {
    const [name, open] = useState('work');
    const feed = useActivity(servers, tabs, 'dev-' + name, noop, noop);
    return <><ActivityPanel feed={feed} server={servers[0]} active={tabs[0]} onReturn={noop}/>
      <WorkspaceSidebar servers={servers} sessions={sessions} terminals={tabs} highlights={feed.highlights}
      grouping={{ collapsed: folded ? ['jobs'] : [], toggle: noop, edit: noop }}
      selected="dev" activeName={name} refreshing={false} inert={false} canCreate selectServer={noop} close={noop}
      onConnect={noop} disconnect={noop} retry={noop} refresh={noop} create={noop} open={open} kill={noop}/></>;
  }
  const find = (selector: string) => mount.querySelector<HTMLElement>(selector);
  try {
    document.documentElement.toggleAttribute('data-effects', true);
    localStorage.removeItem(prefKey);
    localStorage.removeItem(key);
    window.runtime = { EventsOn(name, callback) { if (name === 'terminal:event') emit = callback; return noop; } };
    desktop.notifyTerminal = async () => {};
    const actions: string[] = [];
    desktop.configureAI = async (id, action, tool) => {
      actions.push([id, action, tool].join('/'));
      return [{ tool: 'codex', enabled: true, found: true, updateAvailable: action === 'probe' }];
    };
    flushSync(() => root.render(<Sidebar/>));
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    flushSync(() => find('.feed-bell')!.click());
    await frame();
    const upgrade = find('.integration .primary');
    if (upgrade?.textContent !== '更新脚本') throw Error('A legacy Codex hook needs an upgrade action');
    flushSync(() => upgrade.click());
    await frame();
    if (actions.join(',') !== 'dev/probe/,dev/install/codex' || find('.integration .primary') || !find('.message')?.textContent?.includes('已备份')) {
      throw Error('Updating a legacy hook should leave the integration installed');
    }
    flushSync(() => find('dialog button[aria-label="关闭"]')!.click());
    send('other-work', 'waiting');
    send('other-build', 'done');
    if (find('.session-highlight.done') || !find('.server-row .session-highlight.waiting') || find('.session-card .session-highlight')) {
      throw Error('Another server should prioritize waiting without highlighting a same-name session');
    }
    send('dev-work', 'done');
    send('dev-build', 'waiting');
    const done = find('.session-card.selected .session-highlight.done');
    const waiting = find('.session-card:not(.selected) .session-highlight.waiting');
    if (!done || !waiting || getComputedStyle(done).borderColor === getComputedStyle(waiting).borderColor) {
      throw Error('The active and background sessions should show their own status');
    }
    const animated = matchMedia('(prefers-reduced-motion: no-preference)').matches;
    if (animated !== (getComputedStyle(waiting).animationName === 'session-highlight-pulse')) {
      throw Error('The session pulse should follow the motion preference');
    }
    if (animated && getComputedStyle(waiting).animationIterationCount !== 'infinite') {
      throw Error('Background notifications must continue pulsing until read');
    }
    await new Promise(resolve => setTimeout(resolve, 3150));
    if (find('.session-card.selected .session-highlight') || !waiting.isConnected || !find('.server-row .session-highlight.waiting')) {
      throw Error('Only the current terminal should stop flashing after three seconds');
    }
    document.documentElement.removeAttribute('data-effects');
    if (getComputedStyle(waiting).animationName !== 'none' || getComputedStyle(waiting).borderStyle !== 'solid') {
      throw Error('Disabling effects should leave a static border');
    }
    flushSync(() => root.render(<Sidebar folded/>));
    if (!find('.session-group > .session-highlight.waiting')) throw Error('A folded group should show pending input');
    flushSync(() => root.render(<Sidebar/>));
    send('dev-build', 'running');
    if (find('.session-card .session-highlight.waiting')) throw Error('Resuming should clear an unread waiting border');
    send('dev-work', 'running');
    send('dev-work', 'done');
    send('dev-build', 'done');
    if (!find('.session-card:not(.selected) .session-highlight.done')) throw Error('Completion should highlight the background session');
    if (mount.querySelectorAll('.session-card .session-highlight.done').length !== 2) throw Error('Tied Codex candidates should both flash');
    find('.session-card:not(.selected) .row-main')!.click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (find('.session-card.selected .session-highlight')) throw Error('Reading the session should clear its border');
    flushSync(() => emit({ type: 'disconnected', connectionId: 'other', terminalId: '' }));
    if (find('.server-row .session-highlight')) throw Error('Disconnecting should clear the server border');
    return ['AI sidebar highlights across servers, running, waiting, completion, reading and disconnect',
      'Three-second active flash and persistent background notification animation',
      'Codex notification script upgrade and simultaneous candidate highlights'];
  } finally {
    root.unmount();
    mount.remove();
    window.runtime = runtime;
    desktop.notifyTerminal = notifyTerminal;
    desktop.configureAI = configureAI;
    if (savedMonitor === null) localStorage.removeItem(key);
    else localStorage.setItem(key, savedMonitor);
    document.documentElement.toggleAttribute('data-effects', effects);
    if (savedPrefs !== null) localStorage.setItem(prefKey, savedPrefs);
  }
}
