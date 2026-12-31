import { useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { AIPhase, AITool, TerminalEvent } from '../../shared/contracts';
import { prefKey } from '../src/activity';
import { ActivityPanel } from '../src/ActivityPanel';
import { desktop } from '../src/desktop-api';
import { monitorKey, useActivity } from '../src/use-activity';
import { WorkspaceSidebar } from '../src/WorkspaceSidebar';

export async function runActivityTests() {
  const mount = document.body.appendChild(document.createElement('div'));
  mount.style.width = '232px';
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
  const otherKey = monitorKey(servers[1]);
  const savedOther = localStorage.getItem(otherKey);
  let tabs = servers.flatMap(({ input: { connectionId } }) => sessions.map(({ name, backend }) => {
    const id = connectionId + '-' + name;
    return { key: id, id, connectionId, name, backend, cwd: '' };
  }));
  const noop = () => {};
  let emit!: (event: TerminalEvent) => void;
  const send = (terminalId: string, phase: AIPhase | 'idle', tool: AITool = 'codex') => flushSync(() => emit({
    type: 'ai', tool, phase, terminalId, connectionId: tabs.find(tab => tab.id === terminalId)!.connectionId,
  }));
  function Sidebar({ folded = false, reconnecting = false }: { folded?: boolean; reconnecting?: boolean }) {
    const [name, open] = useState('work');
    const connections = reconnecting ? [{ ...servers[0], info: null }, servers[1]] : servers;
    const feed = useActivity(connections, tabs, 'dev-' + name, noop, noop);
    return <><ActivityPanel feed={feed} server={servers[0]} active={tabs[0]} onReturn={noop}/>
      <WorkspaceSidebar servers={connections} sessions={sessions} terminals={tabs} highlights={feed.highlights} signals={feed.signals}
      grouping={{ collapsed: folded ? ['jobs'] : [], toggle: noop, edit: noop }}
      selected="dev" activeName={name} refreshing={false} inert={false} canCreate selectServer={noop} close={noop}
      onConnect={noop} disconnect={noop} retry={noop} refresh={noop} create={noop} open={open} kill={noop}/></>;
  }
  const find = (selector: string) => mount.querySelector<HTMLElement>(selector);
  try {
    document.documentElement.toggleAttribute('data-effects', true);
    localStorage.removeItem(prefKey);
    localStorage.removeItem(key);
    localStorage.removeItem(otherKey);
    window.runtime = { EventsOn(name, callback) { if (name === 'terminal:event') emit = callback; return noop; } };
    desktop.notifyTerminal = async () => {};
    const actions: string[] = [];
    let issue: 'outdated' | 'modified' | 'missing' = 'outdated';
    desktop.configureAI = async (id, action, tool, token) => {
      actions.push([id, action, tool].join('/'));
      if (id === 'other') return [];
      const repairToken = issue === 'missing' ? 'missing' : 'a'.repeat(64);
      if (action === 'repair' && token !== repairToken) throw Error('Unexpected repair token');
      return [{ tool: 'codex', enabled: true, found: true, ...(action === 'probe'
        ? { updateAvailable: issue === 'outdated', issue, repairToken }
        : action === 'repair' && issue !== 'missing' ? { backupName: 'codex.py.nohop-old.bak' } : {}) }];
    };
    flushSync(() => root.render(<Sidebar/>));
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await frame();
    if (actions.join(',') !== 'dev/discover/,other/discover/' || localStorage.getItem(key) !== '1' || localStorage.getItem(otherKey)) {
      throw Error('First login must discover without installing or remembering an empty server');
    }
    actions.length = 0;
    flushSync(() => find('.feed-bell')!.click());
    await frame();
    const upgrade = find('.integration .primary');
    if (upgrade?.textContent !== '更新脚本') throw Error('A legacy Codex hook needs an upgrade action');
    flushSync(() => upgrade.click());
    await frame();
    if (actions.join(',') !== 'dev/probe/,dev/repair/codex' || find('.integration .primary') || !find('.message')?.textContent?.includes('已备份')) {
      throw Error('Updating a legacy hook should leave the integration installed');
    }
    const click = (selector: string) => flushSync(() => find(selector)!.click());
    issue = 'modified';
    click('[aria-label="重新检测"]'); await frame();
    if (find('.integration .primary')?.textContent !== '修复脚本') throw Error('No repair action');
    click('.integration .primary'); click('.hook-confirm .secondary');
    if (find('.hook-confirm') || actions.at(-1) !== 'dev/probe/') throw Error('Cancelled repair wrote to host');
    click('.integration .primary'); click('.hook-confirm .primary'); await frame();
    if (actions.at(-1) !== 'dev/repair/codex' || find('.hook-warning') || !find('.message')?.textContent?.includes('codex.py.nohop-old.bak')) throw Error('Missing backup or stale warning');
    issue = 'missing';
    click('[aria-label="重新检测"]'); await frame(); click('.integration .primary'); await frame();
    if (!find('.message')?.textContent?.includes('恢复缺失') || actions.some(a => a.includes('remove'))) throw Error('Missing script required uninstall');
    flushSync(() => find('dialog button[aria-label="关闭"]')!.click());
    const animated = matchMedia('(prefers-reduced-motion: no-preference)').matches;
    send('other-work', 'running');
    if (!find('.server-row .ai-working') || find('.session-card .ai-working')) throw Error('Working status leaked to a same-name session');
    send('dev-build', 'running');
    const running = find('.session-card:not(.selected) .row-main .ai-working');
    if (!running || running.title !== 'Codex · 执行中' || find('.session-highlight') || find('.feed-bell b')) {
      throw Error('Work should be visible in the sidebar without producing an alert');
    }
    const card = running.closest('.session-card')!;
    const orbit = running.querySelector('.ai-orbit')!;
    const caption = running.querySelector('span')!;
    if (getComputedStyle(caption).writingMode !== 'vertical-rl' || caption.offsetHeight <= caption.offsetWidth ||
        running.getBoundingClientRect().height > card.getBoundingClientRect().height ||
        running.getBoundingClientRect().right > card.querySelector('.danger')!.getBoundingClientRect().left ||
        running.getBoundingClientRect().left < card.querySelector('strong')!.getBoundingClientRect().right ||
        animated !== (getComputedStyle(orbit).animationName === 'spin')) {
      throw Error('Working indicator must fit between the name and the terminate button and respect reduced motion');
    }
    mount.style.width = '290px';
    if (!caption.offsetWidth || caption.textContent !== '工作中') throw Error('A wide sidebar should display the working label');
    send('dev-build', 'idle');
    if (find('.session-card .ai-working') || find('.feed-bell b') || !find('.server-row .ai-working')) {
      throw Error('An interrupted Codex turn should quietly clear only its own badge');
    }
    send('dev-build', 'running');
    send('dev-work', 'background', 'agy');
    send('dev-work', 'idle');
    flushSync(() => root.render(<Sidebar folded/>));
    if (!find('.session-group .ai-working')?.title.startsWith('2 个会话')) throw Error('Missing folded group activity');
    flushSync(() => root.render(<Sidebar/>));
    send('dev-work', 'cancelled', 'agy');
    if (find('.session-card.selected .ai-working')) throw Error('Cancelled work still appears active');
    send('other-work', 'waiting');
    send('other-build', 'done');
    if (find('.session-highlight.done') || !find('.server-row .session-highlight.waiting') || find('.session-card .session-highlight')) {
      throw Error('Another server should prioritize waiting without highlighting a same-name session');
    }
    send('dev-work', 'done');
    send('dev-build', 'waiting');
    send('dev-work', 'idle');
    send('dev-build', 'idle');
    if (find('.ai-working')) throw Error('Finished or waiting sessions should not look busy');
    const done = find('.session-card.selected .session-highlight.done');
    const waiting = find('.session-card:not(.selected) .session-highlight.waiting');
    if (!done || !waiting || getComputedStyle(done).borderColor === getComputedStyle(waiting).borderColor) {
      throw Error('The active and background sessions should show their own status');
    }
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
    const still = find('.session-card .ai-orbit');
    if (!still || getComputedStyle(still).animationName !== 'none') throw Error('Disabled effects must keep a static working indicator');
    if (find('.session-card .session-highlight.waiting')) throw Error('Resuming should clear an unread waiting border');
    send('dev-work', 'running');
    send('dev-work', 'done');
    send('dev-build', 'done');
    if (find('.ai-working')) throw Error('Completion should clear working indicators');
    if (!find('.session-card:not(.selected) .session-highlight.done')) throw Error('Completion should highlight the background session');
    if (mount.querySelectorAll('.session-card .session-highlight.done').length !== 2) throw Error('Tied Codex candidates should both flash');
    find('.session-card:not(.selected) .row-main')!.click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (find('.session-card.selected .session-highlight')) throw Error('Reading the session should clear its border');
    send('other-work', 'running');
    flushSync(() => emit({ type: 'disconnected', connectionId: 'other', terminalId: '' }));
    if (find('.server-row .session-highlight, .server-row .ai-working') || !find('.server-row .ai-stale')) {
      throw Error('Disconnecting should preserve a muted badge and retire live alerts');
    }
    tabs = tabs.map(tab => tab.id === 'dev-work' ? { ...tab, parked: true } : tab);
    flushSync(() => root.render(<Sidebar/>));
    send('dev-work', 'running');
    if (!find('.session-card .ai-working') || !mount.textContent?.includes('休眠')) throw Error('Sleeping AI work must remain visible');
    tabs = tabs.map(tab => tab.id === 'dev-work' ? { ...tab, parked: false, id: 'resumed' } : tab);
    flushSync(() => root.render(<Sidebar/>));
    await frame();
    if (!find('.session-card .ai-working')) throw Error('Reattaching lost the running indicator');
    send('resumed', 'done');
    if (find('.session-card .ai-working')) throw Error('Reattached session ignored AI completion');
    send('resumed', 'running');
    const attached = tabs;
    tabs = tabs.filter(tab => tab.id !== 'resumed');
    flushSync(() => root.render(<Sidebar/>));
    await frame();
    if (!find('.session-card .ai-working')) throw Error('Closing the tab hid a running tmux task');
    flushSync(() => emit({ type: 'ai', tool: 'codex', phase: 'idle', terminalId: '', connectionId: 'dev', sessionName: 'work' }));
    if (find('.session-card .ai-working')) throw Error('Idle signal missed a closed tab');
    tabs = attached;
    flushSync(() => root.render(null));
    localStorage.setItem(key, '1');
    actions.length = 0;
    flushSync(() => root.render(<Sidebar/>));
    await frame();
    if (actions.join(',') !== 'dev/sync/,other/discover/') throw Error('Sync only previously enabled integrations');
    for (const connectionId of ['dev', 'dev', 'other']) {
      flushSync(() => emit({ type: 'ai-offline', connectionId, terminalId: '' }));
    }
    await new Promise(resolve => setTimeout(resolve, 1100));
    if (actions.join(',') !== 'dev/sync/,other/discover/,dev/probe/') throw Error('Retry only the enabled listener once');
    send('resumed', 'running');
    flushSync(() => root.render(<Sidebar reconnecting/>));
    await frame();
    if (!find('.session-card .ai-stale') || find('.session-card .ai-working') || !find('.hook-warning')) {
      throw Error('A manual reconnect must invalidate a badge even without a disconnect event');
    }
    return ['Manual reconnect retains grey badges when the old transport closes silently',
      'New devices discover only installed hooks, with no settings recorded for empty hosts',
      'Modified hook confirmation and cancellation, backup name, missing script recovery without uninstall',
      'Closing a tab retains its tmux session badge until the host reports idle',
      'AI notifications survive sleep and reconnect, enabled hosts sync managed hooks',
      'AI sidebar highlights across servers, running, waiting, completion, reading and disconnect',
      'AI working badges on sessions, folded groups and other servers with motion preferences',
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
    if (savedOther === null) localStorage.removeItem(otherKey);
    else localStorage.setItem(otherKey, savedOther);
    document.documentElement.toggleAttribute('data-effects', effects);
    if (savedPrefs !== null) localStorage.setItem(prefKey, savedPrefs);
  }
}
