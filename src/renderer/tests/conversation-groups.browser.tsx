import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { App } from '../src/App';
import { desktop } from '../src/desktop-api';
import { closeMinutesKey } from '../src/idle-tabs';
import { orderKey } from '../src/session-order';
import { workspaceKey } from '../src/workspace';

export async function runConversationGroupTests() {
  const original = { ...desktop };
  const runtime = window.runtime;
  const previous = localStorage.getItem(workspaceKey);
  const host = { connectionId: 'dev', host: 'dev', username: 'tester', port: 22, authMethod: 'auto' as const };
  const preference = orderKey(host);
  const previousOrder = localStorage.getItem(preference);
  const previousMinutes = localStorage.getItem(closeMinutesKey);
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
    localStorage.removeItem(preference);
    localStorage.removeItem(closeMinutesKey);
    localStorage.setItem(workspaceKey, JSON.stringify({ selected: 'dev', tabs: [], servers: [host] }));
    flushSync(() => root.render(<App/>));
    await wait('.session-group-edit:enabled');
    click('button[aria-label="终端设置"]');
    const timeout = find('select[aria-label="后台标签自动关闭"]') as HTMLSelectElement;
    if (timeout.value !== '30') throw Error('Missing default 30-minute close preference');
    timeout.value = '0';
    flushSync(() => timeout.dispatchEvent(new Event('change', { bubbles: true })));
    click('dialog [aria-label="关闭"]');
    if (localStorage.getItem(closeMinutesKey) !== '0') throw Error('Could not turn off automatic closing');
    const order = () => [...mount.querySelectorAll('.session-card strong')].map(node => node.textContent).join();
    const grip = (label: string) => find('[aria-label="调整顺序 ' + label + '"]')!;
    const down = (label: string) => grip(label).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const drag = grip('日志');
    // Synthetic pointer events don't create a native active pointer.
    drag.setPointerCapture = () => {};
    const point = (type: string, clientY: number) => drag.dispatchEvent(new PointerEvent(type, {
      pointerId: 1, isPrimary: true, pointerType: 'touch', clientY, bubbles: true, cancelable: true,
    }));
    const y = drag.getBoundingClientRect().top;
    point('pointerdown', y);
    point('pointermove', y - 200);
    await frame();
    point('pointercancel', y - 200);
    if (order() !== names.join() || find('.reordering') || find('.sorting')) throw Error('Cancelled drag changed the order');
    point('pointerdown', y);
    point('pointermove', y - 200);
    await frame();
    if (!find('.session-list.reordering .lifted') || !find('.session-list .sorting:not(.lifted)')?.style.translate) {
      throw Error('Drag should lift the selected row and make space between neighbours');
    }
    point('pointerup', y - 200);
    if (order() !== '日志,训练,验证' || find('.reordering') || opened) throw Error('Drag did not reorder the session list');
    click('[aria-label="刷新会话"]');
    await frame();
    if (order() !== '日志,训练,验证') throw Error('Reload discarded the local order');
    down('日志'); down('日志');
    if (order() !== names.join()) throw Error('Keyboard reordering failed');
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
    down('训练'); down('实验');
    if (order() !== '日志,验证,训练') throw Error('Group and member reordering should be independent');
    click('.session-list .session-card .row-main');
    await wait('[aria-label="关闭标签 日志"]');
    const keep = find('[aria-label="关闭标签 验证"]')!.closest('.terminal-tab')!;
    flushSync(() => keep.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    const others = [...document.querySelectorAll<HTMLButtonElement>('.tab-context-menu button')]
      .find(button => button.textContent === '关闭其他标签页');
    if (!others || others.disabled) throw Error('Missing Close Other Tabs action');
    flushSync(() => others.click());
    await wait('.terminal-tab.active [aria-label="关闭标签 验证"]');
    if (find('[aria-label="关闭标签 日志"]') || order() !== '日志,验证,训练') {
      throw Error('Close Other Tabs must select the clicked tab and leave persistent sessions alone');
    }
    click('.terminal-tab [aria-label="关闭标签 验证"]');
    await wait('.workspace-start');
    if (!find('.session-list .group-toggle[aria-expanded=true]')) throw Error('Closing the last open tab lost group membership');
    root.unmount(); root = createRoot(mount);
    flushSync(() => root.render(<App/>));
    await wait('.session-list .group-toggle[aria-expanded=true]');
    if (order() !== '日志,验证,训练') throw Error('Sidebar order was not restored');
    down('日志'); down('验证');
    click('.session-list .group-toggle');
    await wait('.workspace-start [role=treeitem][aria-expanded=false]');
    click('.session-heading .session-group-edit');
    click('.conversation-list input');
    click('.conversation-groups .primary');
    await wait(folded);
    if (find(folded + ' b')?.textContent !== '1' || mount.querySelectorAll('.session-card').length !== 2) throw Error('Ungrouping changed unrelated sessions');
    // The sidebar can still have a stale list when another device kills an
    // unopened session. Reclaim the gap without rewriting a user's own input.
    const dialog = 'dialog[aria-label="新建会话"]';
    const nameInput = dialog + ' form > label:first-of-type input';
    const name = () => (find(nameInput) as HTMLInputElement).value;
    const list = desktop.listSessions;
    const size = names.length;
    names.push('nohop-work', ...Array.from({ length: 10 }, (_, i) => 'nohop-work-' + (i + 2)));
    click('[aria-label="刷新会话"]');
    await wait('[aria-label="调整顺序 nohop-work-11"]');
    let probes = 0;
    desktop.listSessions = async (id, passive) => {
      if (passive) probes++;
      return list(id, passive);
    };
    names.splice(size + 1, 1);
    click('aside footer .primary');
    await wait(dialog + ' .primary:enabled');
    if (name() !== 'nohop-work-2' || probes !== 1 || !find('.session-resume')?.textContent?.includes('nohop-work')) {
      throw Error('Default name did not reuse the smallest released number while preserving the detached session');
    }
    click(dialog + ' [aria-label="关闭"]');
    names.splice(size, 1);
    click('aside footer .primary');
    input(nameInput, '自己起的名字');
    await frame();
    if (name() !== '自己起的名字' || find('.session-resume') || order().split(',').includes('nohop-work')) {
      throw Error('A delayed name check overwrote manual input or retained an obsolete session');
    }
    click(dialog + ' [aria-label="关闭"]');
    desktop.listSessions = list;
    names.splice(size);
    click('aside footer .primary');
    await wait('dialog[aria-label="新建会话"] .group-picker input');
    if (name() !== 'nohop-work') throw Error('The original unnumbered name should be free again');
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
    if (previousOrder === null) localStorage.removeItem(preference);
    else localStorage.setItem(preference, previousOrder);
    if (previousMinutes === null) localStorage.removeItem(closeMinutesKey);
    else localStorage.setItem(closeMinutesKey, previousMinutes);
  }
}
