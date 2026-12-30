import { Terminal } from '@xterm/xterm';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { Activity } from '../src/activity';
import { Composer } from '../src/Composer';
import { pasteDraft } from '../src/terminal-input';

export async function runComposerTests() {
  const mount = document.body.appendChild(document.createElement('div'));
  const surface = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  const terminal = new Terminal();
  terminal.open(surface);
  const received: string[] = [];
  terminal.onData(data => received.push(data));
  const output = (data: string) => new Promise<void>(resolve => terminal.write(data, resolve));
  const text = '跑完整测试\n再分析失败案例';
  const draft = { current: text };
  const run: Activity = { tool: 'codex', phase: 'running', at: 10 };
  const render = (codexRun?: Activity) => flushSync(() => root.render(<Composer draft={draft} target="Test"
    codexRun={codexRun} submit={(value, action) => pasteDraft(terminal, value, action)}
    dismiss={() => root.render(null)}/>));
  const button = (label: string) => Array.from(mount.querySelectorAll('button')).find(b => b.textContent === label);
  function click(label: string) {
    const el = button(label);
    if (!el || el.disabled) throw Error('Unavailable composer action ' + label);
    flushSync(() => el.click());
  }
  try {
    render();
    if (button('排到下一轮')) throw Error('Offered queue for a regular terminal');
    render(run);
    click('排到下一轮');
    render({ ...run, at: 20 });
    if (!button('确认排队')?.disabled || received.length || draft.current !== text) throw Error('Stale confirmation');
    click('返回编辑');
    click('排到下一轮');
    click('确认排队');
    if (!mount.querySelector('[role=alert]') || received.length || draft.current !== text) throw Error('Unprotected paste');
    await output('\x1b[?2004h');
    click('确认排队');
    const pasted = '\x1b[200~跑完整测试\r再分析失败案例\x1b[201~';
    if (received.join('') !== pasted + '\t' || draft.current) throw Error('Queue needs one bracketed paste and Tab');
    for (const [label, suffix] of [['填入', ''], ['发送', '\r']]) {
      received.length = 0;
      draft.current = text;
      render(run);
      click(label);
      click('确认' + label);
      if (received.join('') !== pasted + suffix) throw Error('Changed composer action ' + label);
    }
    return ['Codex queue uses Tab after confirmed bracketed paste and rejects stale turns',
      'Composer fill and send retain their original key behavior'];
  } finally {
    root.unmount();
    terminal.dispose();
    mount.remove();
    surface.remove();
  }
}
