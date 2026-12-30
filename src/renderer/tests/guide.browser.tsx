import { createRoot } from 'react-dom/client';
import { AppearanceProvider } from '../src/Appearance';
import { desktop } from '../src/desktop-api';
import { GuidedApp } from '../src/guide/GuidedApp';
import { guideKey, readProgress } from '../src/guide/progress';
import { createPractice } from '../src/practice/adapter';
import { workspaceKey } from '../src/workspace';

function check(value: unknown, message: string): asserts value { if (!value) throw Error(message); }

export async function runGuideTests() {
  const mount = document.body.appendChild(document.createElement('div'));
  const saved = { ...localStorage };
  const original = { ...desktop };
  const runtime = window.runtime;
  // Model an already-connected parent. Any calls made by the iframe to
  // connect or disconnect on the parent API will fail the isolation check.
  const parent = createPractice(2, 'monitor', false, () => {});
  let connections = 0, disconnections = 0;
  let root = createRoot(mount);
  const render = () => root.render(<AppearanceProvider><GuidedApp/></AppearanceProvider>);
  const wait = async (selector: string, node: ParentNode = mount) => {
    for (let i = 0; i < 200; i++) {
      const el = node.querySelector<HTMLElement>(selector);
      if (el) return el;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error('Missing guide control ' + selector);
  };
  const click = async (selector: string, text?: string) => {
    const node = await wait(selector);
    const el = text ? [...node.querySelectorAll('button')].find(button => button.textContent === text) : node;
    check(el, 'Missing guide button ' + text);
    el.click();
  };
  const practice = async (step: string) => {
    await wait('.guide-tip[data-step="' + step + '"]');
    const frame = mount.querySelector('iframe')!.contentWindow!;
    check(frame.localStorage !== localStorage && !frame.go, 'Practice must not bind the parent storage or native transport');
    return frame.document;
  };
  try {
    window.runtime = { EventsOn: () => () => {} };
    Object.assign(desktop, parent.api);
    desktop.connect = input => { connections++; return parent.api.connect(input); };
    desktop.disconnect = id => { disconnections++; return parent.api.disconnect(id); };
    localStorage.clear();
    render();
    await click('.guide-welcome', '开始模拟练习');
    await practice('save');
    await click('.guide-tip', '跳过本节');
    const doc = await practice('new');
    (await wait('[data-guide=new]:enabled', doc)).click();
    await practice('create');
    await click('.guide-tip', '暂时退出');
    await click('.guide-entry');
    check(readProgress(localStorage).progress[1].status === 'skipped', 'Skipped lesson must be remembered');
    await click('.guide-catalog [data-chapter="2"]');
    await practice('create');
    await click('.guide-tip', '上一步');
    await practice('new');
    await click('.guide-tip', '全部跳过');
    await click('.guide-confirm', '取消');
    await click('.guide-tip', '全部跳过');
    await click('.guide-confirm', '确认跳过');
    await wait('.guide-entry');
    const items = Object.values(readProgress(localStorage).progress);
    check(items.length === 12 && items.every(item => item.status === 'skipped'), 'Skip all must require confirmation');
    check(!connections && !disconnections, 'First-run practice must not start any real connection');

    await click('.guide-entry');
    await click('.guide-modes', '真实环境');
    await click('.guide-catalog [data-chapter="1"]');
    await wait('.guide-real .guide-spot', document);
    check(!mount.querySelector('iframe'), 'Live steps must use the current document');
    await click('[data-guide=add]');
    await wait('dialog[open] .guide-real .guide-tip');
    await click('.guide-real .guide-tip', '暂时退出');
    check(!connections && !disconnections, 'Showing live guidance should never trigger a connection');

    root.unmount();
    localStorage.removeItem(guideKey);
    localStorage.setItem(workspaceKey, parent.storage.getItem(workspaceKey)!);
    root = createRoot(mount);
    render();
    const terminal = await wait('.terminal-host .xterm');
    check(!mount.querySelector('.guide-welcome') && connections === 1, 'Existing workspace must bypass welcome');
    await click('[aria-label="终端设置"]');
    await click('dialog[open]', '使用引导');
    await click('.guide-catalog [data-chapter="2"]');
    const before = await practice('new');
    (await wait('[data-guide=new]:enabled', before)).click();
    await practice('create');
    await click('.guide-tip', '重新学习');
    const after = await practice('new');
    check(before !== after, 'Restart must discard any in-memory sample changes');
    await click('.practice-header button');
    await new Promise(done => requestAnimationFrame(done));
    check(!mount.querySelector('iframe'), 'Exiting practice must unload the simulation');
    check(terminal.isConnected && connections === 1 && !disconnections, 'Original terminal must stay mounted and connected');
    return ['Guide welcome, skip confirmation, resume, back, restart and existing workspace isolation'];
  } finally {
    root.unmount(); mount.remove(); parent.dispose();
    window.runtime = runtime;
    Object.assign(desktop, original);
    localStorage.clear();
    for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
  }
}
