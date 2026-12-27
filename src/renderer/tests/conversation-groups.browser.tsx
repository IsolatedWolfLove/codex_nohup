import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { App } from '../src/App';
import { desktop } from '../src/desktop-api';
import { workspaceKey } from '../src/workspace';

export async function runConversationGroupTests() {
  const original = { ...desktop };
  const runtime = window.runtime;
  const previous = localStorage.getItem(workspaceKey);
  const mount = document.body.appendChild(document.createElement('div'));
  let root = createRoot(mount);
  const find = (selector: string) => mount.querySelector<HTMLElement>(selector);
  const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const wait = async (selector: string) => {
    for (let i = 0; i < 50 && !find(selector); i++) await frame();
    if (!find(selector)) throw Error('Missing conversation control ' + selector + ' ' + mount.textContent?.slice(0, 250));
    return find(selector)!;
  };
  const input = (selector: string, value: string) => {
    const element = find(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    flushSync(() => element.dispatchEvent(new Event('input', { bubbles: true })));
  };
  const click = (selector: string) => flushSync(() => find(selector)!.click());
  const names = ['训练', '验证', '日志'];
  let opened = 0;
  try {
    window.runtime = { EventsOn: () => () => {} };
    desktop.appVersion = async () => 'fixture';
    desktop.checkForUpdate = async () => { throw Error('offline'); };
    desktop.listSSHHosts = desktop.listSSHKeys = async () => [];
    desktop.configureAI = async () => [];
    desktop.connect = async ({ connectionId, host }) => ({ connectionId, host, platform: 'linux', backend: 'tmux' });
    desktop.listSessions = async () => names.map(name => ({ name, attached: false, backend: 'tmux' }));
    desktop.openSession = async request => {
      if (!request.existingOnly) names.push(request.name);
      return { terminalId: 'dev:' + ++opened, sessionName: request.name, backend: 'tmux' };
    };
    desktop.setTerminalBackground = desktop.closeTerminal = desktop.readyTerminalView = desktop.resizeTerminal = async () => {};
    desktop.terminalDirectory = async () => '/tmp';
    desktop.getTerminalScrollState = async () => ({ lines: 0, position: 0, rows: 24 });
    localStorage.setItem(workspaceKey, JSON.stringify({ selected: 'dev', tabs: [],
      servers: [{ connectionId: 'dev', host: 'dev', username: 'tester', port: 22, authMethod: 'auto' }] }));
    flushSync(() => root.render(<App/>));
    await wait('.session-group-edit:enabled');
    click('.session-group-edit');
    const choices = mount.querySelectorAll<HTMLInputElement>('.conversation-list input');
    flushSync(() => { choices[0].click(); choices[1].click(); });
    input('.conversation-groups .group-picker input', '实验');
    click('.conversation-groups .primary');
    const folded = '.session-list .group-toggle[aria-expanded=false]';
    await wait(folded);
    if (opened || mount.querySelectorAll('.session-card').length !== 1 || find(folded + ' b')?.textContent !== '2') {
      throw Error('Grouping must not open sessions or expose folded rows');
    }
    const search = '.workspace-start [role=combobox]';
    input(search, '验证');
    if (!find('.workspace-start [role=option]')?.textContent?.includes('验证')) throw Error('Search missed a folded session');
    click('.workspace-start [role=option]');
    await wait('.tab-bar .group-toggle[aria-current=true]');
    if (find('.terminal-tab') || !find(folded) || opened !== 1) throw Error('Opening a grouped session expanded the group');
    click(folded);
    await wait('.terminal-tab.active');
    if (mount.querySelectorAll('.session-card').length !== 3) throw Error('Sidebar and tab bar expansion diverged');
    click('.terminal-tab [aria-label="关闭标签 验证"]');
    await wait('.workspace-start');
    if (!find('.session-list .group-toggle[aria-expanded=true]')) throw Error('Closing the last open tab lost group membership');
    root.unmount(); root = createRoot(mount);
    flushSync(() => root.render(<App/>));
    await wait('.session-list .group-toggle[aria-expanded=true]');
    click('.session-list .group-toggle');
    await wait('.workspace-start [role=treeitem][aria-expanded=false]');
    click('.session-heading .session-group-edit');
    click('.conversation-list input');
    click('.conversation-groups .primary');
    await wait(folded);
    if (find(folded + ' b')?.textContent !== '1' || mount.querySelectorAll('.session-card').length !== 2) throw Error('Ungrouping changed unrelated sessions');
    click('aside footer .primary');
    await wait('dialog[aria-label="新建会话"] .group-picker input');
    input('dialog[aria-label="新建会话"] .group-picker input', '新项目');
    click('dialog[aria-label="新建会话"] .primary');
    await wait('.tab-bar .group-toggle[aria-current=true][aria-expanded=false]');
    if (find('.terminal-tab') || !find('.tab-bar nav')?.textContent?.includes('新项目')) throw Error('A new tab must start folded');
    window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, code: 'KeyP' }));
    await wait('.session-switcher [role=treeitem][aria-expanded=false]');
    input('.session-switcher [role=combobox]', '新项目');
    if (!find('.session-switcher [role=option]')?.textContent?.includes('nohop-work')) throw Error('Group name search missed a new tab');
  } finally {
    root.unmount(); mount.remove();
    window.runtime = runtime;
    Object.assign(desktop, original);
    if (previous === null) localStorage.removeItem(workspaceKey);
    else localStorage.setItem(workspaceKey, previous);
  }
}
