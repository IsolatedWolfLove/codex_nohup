import { Terminal } from '@xterm/xterm';
import { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { desktop } from '../src/desktop-api';
import { useTerminalClipboard } from '../src/use-terminal-clipboard';
import { clipboardHistory } from '../src/clipboard-history';
import { TerminalDrop } from '../src/TerminalDrop';
import type { TerminalDrop as Drop } from '../../shared/contracts';

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
function check(value: unknown, message: string) { if (!value) throw Error(message); }

export async function runCopyTests(surface: HTMLElement) {
  const scenarios: string[] = [], sent: string[] = [], copies: string[] = [];
  const files: { path: string; download: boolean }[] = [];
  const original = { clipboardSetText: desktop.clipboardSetText, clipboardGetText: desktop.clipboardGetText,
    clipboardGetImage: desktop.clipboardGetImage, terminalSnapshot: desktop.terminalSnapshot };
  let clipboardText = 'previous', imageReads = 0, failCopy = false;
  const runtime = window.runtime;
  let drop: ((data: Drop) => void) | undefined;
  window.runtime = { EventsOn: (name, listener) => {
    if (name === 'terminal:drop') drop = listener;
    return () => { drop = undefined; };
  } };
  desktop.clipboardSetText = async value => {
    if (failCopy) throw Error('Clipboard busy');
    clipboardText = value; copies.push(value);
  };
  desktop.clipboardGetText = async () => clipboardText;
  desktop.clipboardGetImage = async () => { imageReads++; return ''; };
  const item = { key: 'test', id: 'sample', connectionId: 'example', name: 'test', backend: 'local', cwd: '' };
  const t = new Terminal({ cols: 48, rows: 10, fontSize: 16 });
  t.open(surface);
  t.onData(value => sent.push(value));
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);
  let binding: ReturnType<ReturnType<typeof useTerminalClipboard>['bind']>;
  function Fixture({ focused = true }: { focused?: boolean }) {
    const ref = useRef<Terminal | null>(t);
    const clipboard = useTerminalClipboard(item, 'Example', 'test', focused, ref, () => {}, async () => {},
      (path, download) => { files.push({ path, download }); });
    useLayoutEffect(() => {
      binding = clipboard.bind(t, surface);
      return () => binding.dispose();
    }, [clipboard.bind]);
    return <>{clipboard.ui}<TerminalDrop id={item.id} backend={item.backend} terminal={ref} reset={() => {}}/></>;
  }
  const output = (data: string) => new Promise<void>(resolve => t.write(data, resolve));
  const key = (key: string, code: string, keyCode: number, shiftKey = false) => {
    for (const type of ['keydown', 'keyup']) t.textarea!.dispatchEvent(new KeyboardEvent(type, {
      key, code, keyCode, which: keyCode, ctrlKey: code !== 'Escape', shiftKey, bubbles: true, cancelable: true,
    }));
  };
  const mouse = (type: string, col: number, shiftKey = false, button = 0) => {
    const screen = surface.querySelector('.xterm-screen')!;
    const r = screen.getBoundingClientRect();
    screen.dispatchEvent(new MouseEvent(type, { clientX: r.left + (col + 0.18) * r.width / t.cols,
      clientY: r.top + r.height / t.rows / 2, detail: 1, shiftKey, bubbles: true, cancelable: true,
      button, buttons: type === 'mouseup' ? 0 : button === 2 ? 2 : 1 }));
  };
  const rightClick = (shift = false) => {
    mouse('mousedown', 2, shift, 2); mouse('contextmenu', 2, shift, 2); mouse('mouseup', 2, shift, 2);
  };
  const drag = (shift = false) => {
    mouse('mousedown', 0, shift); mouse('mousemove', 5, shift); mouse('mouseup', 5, shift);
  };
  try {
    flushSync(() => root.render(<Fixture/>));
    t.focus();
    await output('first line\r\n~~~js\r\nconst x = 1;\r\n~~~');
    drag();
    await frame();
    check(!copies.length && clipboardText === 'previous' && t.hasSelection(), 'Dragging must leave the clipboard untouched');
    failCopy = true;
    rightClick(); await frame();
    check(t.hasSelection() && !sent.length && clipboardText === 'previous', 'Failed copy must keep the selection for retry');
    failCopy = false;
    rightClick(); await frame();
    check(copies.length === 1 && clipboardText === 'first' && !binding!.hasSelection() && !sent.length,
      'Right click must copy once and clear the successful selection');
    rightClick(); await frame();
    check(sent.join('') === 'first' && !imageReads && copies.length === 1, 'Second right click must only paste text');
    sent.length = 0;
    clipboardText = 'danger\n';
    rightClick(); await frame();
    check(!sent.length && mount.querySelector('.app-dialog[open]'), 'Right click must confirm a trailing newline');
    mount.querySelector<HTMLButtonElement>('.app-dialog .secondary')!.click();
    await frame();
    t.select(20, 0, 3);
    rightClick(); await frame();
    check(!sent.length && !mount.querySelector('.app-dialog[open]') && copies.length === 1,
      'Selected blank cells must not trigger paste');
    key('Escape', 'Escape', 27);
    scenarios.push('Select without writing, right click to copy then paste text, with retry and multiline protection');

    drag();
    key('c', 'KeyC', 67);
    key('C', 'KeyC', 67, true);
    key('Insert', 'Insert', 45);
    await frame();
    check(copies.length === 4 && copies.every(v => v === 'first') && !sent.length, 'Selection shortcuts must not send ETX');
    key('Escape', 'Escape', 27); key('c', 'KeyC', 67);
    check(!t.hasSelection() && sent.join('') === '\x03', 'Esc must cancel selection, then Ctrl+C must interrupt');
    sent.length = copies.length = 0;
    scenarios.push('Ctrl+C and Esc respect the selection');

    await output('\x1b[?1000h\x1b[?1006h');
    drag(true);
    rightClick();
    await frame();
    check(!sent.length && copies.join(',') === 'first' && !binding!.hasSelection(), 'Shift drag and right click must not reach a mouse-tracking TUI');
    drag(true);
    rightClick(true);
    await frame();
    await output('\x1b[Hother line');
    await frame();
    check(!t.hasSelection() && mount.querySelector('.copy-pinned'), 'Redraw must remove a misleading highlight');
    document.querySelector<HTMLButtonElement>('.terminal-context-menu button')!.click();
    key('c', 'KeyC', 67);
    await frame();
    check(!sent.length && copies.join(',') === 'first,first,first', 'Redraw must preserve menu and keyboard copy text');
    key('Escape', 'Escape', 27);
    scenarios.push('Forced selection with TUI mouse reporting and a stable selection through redraws');

    key(' ', 'Space', 32, true);
    const deadline = performance.now() + 2000;
    let modal: Element | null;
    do {
      await frame();
      modal = mount.querySelector('.copy-mode[open]');
    } while (!modal && performance.now() < deadline);
    if (!modal) throw Error('The lazy-loaded copy dialog never opened');
    await output('\x1b[Hnew output');
    check(modal.querySelector('pre')?.textContent?.startsWith('other line'), 'Copy mode must hold a snapshot while SSH output continues');
    const find = modal.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(find, 'line');
    find.dispatchEvent(new Event('input', { bubbles: true }));
    await frame();
    check(window.getSelection()?.toString() === 'line', 'Snapshot search must select the result');
    modal.querySelector<HTMLButtonElement>('footer .primary')!.click();
    modal.querySelectorAll<HTMLButtonElement>('footer button')[2].click();
    await frame();
    check(copies.slice(-2).join(',') === 'line,const x = 1;', 'Copy mode selection and fenced code');
    modal.querySelector<HTMLButtonElement>('header .icon')!.click();
    await frame();
    scenarios.push('Frozen copy mode, literal search and code block extraction');

    const paste = () => {
      const data = new DataTransfer();
      data.setData('text/plain', 'one\ntwo');
      t.textarea!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    };
    paste(); await frame();
    check(!sent.length && mount.querySelector('.app-dialog[open]'), 'Native multiline paste must wait for confirmation');
    mount.querySelector<HTMLButtonElement>('.app-dialog .secondary')!.click();
    await frame(); paste(); await frame();
    check(!sent.length, 'Cancelled paste must not send input');
    mount.querySelector<HTMLButtonElement>('.app-dialog .primary')!.click();
    await frame();
    check(sent.join('') === 'one\rtwo', 'Confirmed paste must use xterm paste processing once');
    scenarios.push('Native multiline paste waits for confirmation and supports cancellation');

    sent.length = copies.length = 0;
    const osc = '\x1b]52;c;' + btoa('remote') + '\x07';
    binding!.startReplay(); await output(osc); binding!.finishReplay();
    await output('\x1b]52;c;?\x07');
    await frame();
    check(!mount.querySelector('.remote-copy') && !copies.length && !sent.length, 'Replay and read requests must have no clipboard effects');
    flushSync(() => root.render(<Fixture focused={false}/>));
    await output(osc); await frame();
    check(!copies.length && !mount.querySelector('.remote-copy'), 'An inactive terminal must not request clipboard access');
    flushSync(() => root.render(<Fixture/>));
    await output(osc); await frame();
    check(!copies.length && mount.querySelector('.remote-copy'), 'Remote writes require approval by default');
    mount.querySelector<HTMLButtonElement>('.remote-copy .primary')!.click(); await frame();
    check(copies.join('') === 'remote' && !localStorage.getItem('nohop.osc52.v1.test'), 'One-time approval must not persist');
    scenarios.push('OSC 52 ignores replay and reads, and prompts for a live write');

    const screen = surface.querySelector('.xterm-screen')!;
    const bounds = screen.getBoundingClientRect();
    const touch = new Touch({ identifier: 1, target: screen, clientX: bounds.left + bounds.width / t.cols,
      clientY: bounds.top + bounds.height / t.rows / 2 });
    screen.dispatchEvent(new TouchEvent('touchstart', { touches: [touch], bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 520));
    screen.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true }));
    await frame();
    check(window.getSelection()?.toString() === 'new' && mount.querySelectorAll('.copy-handle').length === 2,
      'Long press must select the touched word with two handles');
    check(document.activeElement !== t.textarea, 'Touch selection must not focus the terminal keyboard');
    mount.querySelector<HTMLButtonElement>('.copy-mode header .icon')!.click();
    await frame();
    scenarios.push('Touch long press opens a word selection with two handles');

    const moved = new Touch({ identifier: 1, target: screen, clientX: touch.clientX, clientY: touch.clientY + 52 });
    screen.dispatchEvent(new TouchEvent('touchstart', { touches: [touch], bubbles: true }));
    screen.dispatchEvent(new TouchEvent('touchmove', { touches: [moved], bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 470));
    screen.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true }));
    await frame();
    check(!mount.querySelector('.copy-mode[open]'), 'Scrolling must cancel long press');
    await output('\x1b[H\x1b[2K/work/config.yaml:12:3');
    screen.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', pointerId: 9, isPrimary: true,
      clientX: touch.clientX, clientY: touch.clientY, bubbles: true }));
    screen.dispatchEvent(new PointerEvent('contextmenu', { pointerType: 'touch', bubbles: true, cancelable: true }));
    screen.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', pointerId: 9, bubbles: true }));
    await frame();
    const fileButton = mount.querySelector<HTMLButtonElement>('.copy-mode .copy-info button');
    check(fileButton?.title === '/work/config.yaml', 'A selected filename must offer the file without line and column');
    fileButton!.click();
    await frame();
    check(files.length === 1 && !files[0].download && files[0].path === '/work/config.yaml' && !mount.querySelector('.copy-mode[open]'),
      'Using SFTP on touch must dismiss the snapshot and route precisely once');
    await output('\x1b[H\x1b[2Knew output');
    scenarios.push('Touch scrolling cancels long press and Android contextmenu opens a single actionable path');

    copies.length = sent.length = 0;
    item.backend = 'tmux';
    desktop.terminalSnapshot = async () => 'alpha beta gamma\n中文测试\n$ npm test\nerror: missing file\n$ pwd\n/work';
    await output('\x1b[?1049h\x1b[Hbefore redraw\x1b[?1002h\x1b[?1006h');
    screen.dispatchEvent(new TouchEvent('touchstart', { touches: [touch], bubbles: true }));
    for (let n = 0; n < 10; n++) {
      await output('\x1b[Hafter redraw ' + n + '\x1b[?1002h');
      await new Promise(resolve => setTimeout(resolve, 48));
    }
    screen.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true }));
    await frame();
    const touchMode = mount.querySelector<HTMLDialogElement>('.copy-mode[open]')!;
    check(touchMode.querySelector('pre')?.textContent?.startsWith('before'), 'A touch uses the frame at press, never a later redraw');
    window.getSelection()?.collapse(touchMode.querySelector('pre')!.firstChild!, 0);
    await frame();
    touchMode.querySelector<HTMLButtonElement>('footer .primary')!.click();
    await frame();
    check(copies.join('') === 'before' && !sent.length, 'IME dismissal or native selection collapse must not discard a touch selection');
    scenarios.push('Long press freezes the touched word despite alternate-screen mouse reporting and continuous redraw');

    touchMode.querySelector<HTMLButtonElement>('header .secondary')!.click();
    await frame(); await frame();
    const pre = touchMode.querySelector('pre')!;
    const node = pre.firstChild!;
    const copyButton = touchMode.querySelector<HTMLButtonElement>('footer .primary')!;
    check(pre.textContent?.startsWith('alpha beta') && copyButton.disabled, 'Switching to tmux must clear the old selection');
    window.getSelection()!.setBaseAndExtent(node, 19, node, 6);
    await frame();
    check(!copyButton.disabled, 'Native Android selection handles should activate the copy button');
    window.getSelection()!.collapse(node, 0);
    await frame();
    copyButton.click();
    await frame();
    check(copies.at(-1) === 'beta gamma\n中文', 'Keep the backwards multi-line selection through a native collapse');
    for (const [type, offset] of [['pointerdown', 10], ['pointermove', 0], ['pointerup', 0]] as const) {
      const range = new Range();
      range.setStart(node, offset); range.collapse(true);
      const box = range.getBoundingClientRect();
      pre.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 5, bubbles: true, isPrimary: true,
        clientX: box.left + 1, clientY: box.top + box.height / 2 }));
    }
    pre.click();
    await frame();
    copyButton.click();
    await frame();
    check(copies.at(-1) === 'alpha beta', 'A finger drag should not be replaced by a tap after release');
    scenarios.push('Touch drag, reverse native selection and clipboard buttons in tmux history');

    const clickHistory = async (selector: string) => {
      document.querySelector<HTMLButtonElement>(selector)!.click();
      await frame();
    };
    await clickHistory('.copy-mode [aria-label="历史回放"]');
    for (let n = 0; n < 60 && !document.querySelector('.output-history[open]'); n++) await frame();
    await clickHistory('.output-history button.bad');
    check(document.querySelector('.output-log .current')?.textContent?.includes('missing file'), 'The marker must seek to the error');
    await clickHistory('.output-log + .output-actions button:last-child');
    await frame();
    check(window.getSelection()?.toString() === 'error: missing file' && !copyButton.disabled && !sent.length,
      'Locating history must select the original text without sending input');
    scenarios.push('History markers return to an actionable tmux selection');

    await clickHistory('.copy-mode [aria-label="命令卡片"]');
    await clickHistory('.command-list article:first-child button:last-child');
    check(!sent.length && document.querySelector<HTMLInputElement>('[aria-label="待执行命令"]')?.value === 'pwd',
      'Previewing a detected command must not run it');
    await clickHistory('.output-history dialog[open] footer .secondary');
    check(sent.join('') === 'pwd' && !document.querySelector('.copy-mode[open]'), 'Insert must not append Enter or duplicate input');
    item.backend = 'local';
    scenarios.push('Command cards require confirmation before sending text and support insert without Enter');

    copies.length = sent.length = 0;
    await output('\x1b[Hstart redraw');
    mouse('mousedown', 0); mouse('mousemove', 2);
    await output('\x1b[Hlater redraw\x1b[?1002h');
    mouse('mousemove', 5); mouse('mouseup', 5);
    await output('\x1b[?1002l\x1b[?1002h\x1b[Hfinal redraw');
    await frame();
    key('c', 'KeyC', 67);
    await frame();
    check(copies.join(',') === 'start' && !sent.length, 'Direct drag must keep press-time text through repaint and mouse protocol switches');
    key('Escape', 'Escape', 27);
    mouse('mousedown', 3); mouse('mouseup', 3);
    check(sent.join('').includes('\x1b[<0;4;1M') && sent.join('').includes('\x1b[<0;4;1m'), 'A plain TUI click must still deliver press and release');
    sent.length = 0;
    await output('\x1b[?1002l\x1b[?1049l');
    scenarios.push('Direct desktop drag across a repaint preserves original text and forwards ordinary TUI clicks');

    copies.length = 0;
    await output('\x1b[?1000l\x1b[?1006l');
    await output('\x1b[H云端A is working');
    mouse('mousedown', 0); mouse('mousemove', 2);
    await output('\x1b[Hlater response');
    mouse('mousemove', 5); mouse('mouseup', 5);
    await frame();
    key('c', 'KeyC', 67);
    await frame();
    check(copies.join(',') === '云端A' && !sent.length, 'A repaint during a native xterm drag must preserve the original wide cells');
    key('Escape', 'Escape', 27);
    scenarios.push('Plain terminal selection survives a redraw during a drag, including wide characters');
    copies.length = 0;
    await output('\x1b[Hnew output');
    localStorage.setItem('nohop.copy.v1', JSON.stringify({ autoCopy: true, rightClick: 'smart', clearAfterCopy: true }));
    window.dispatchEvent(new Event('nohop:copy-changed'));
    await frame();
    mouse('mousedown', 0); mouse('mousemove', 3); mouse('mouseup', 3);
    await frame();
    check(!copies.length && t.hasSelection(), 'Old smart defaults must not re-enable automatic copying');
    key('c', 'KeyC', 67); await frame();
    check(copies.join('') === 'new' && !binding!.hasSelection(), 'Clear-after-copy must dismiss a successful selection');
    localStorage.setItem('nohop.copy.v2', JSON.stringify({ autoCopy: true, rightClick: 'putty' }));
    window.dispatchEvent(new Event('nohop:copy-changed'));
    await frame();
    drag(); await frame();
    check(copies.join(',') === 'new,new o' && t.hasSelection(), 'Automatic copying remains available by choice');
    rightClick(); await frame();
    check(imageReads === 1 && sent.join('') === 'new o', 'PuTTY paste still reads images and ignores the selection');
    scenarios.push('Legacy preferences adopt manual copying, explicit auto-copy and PuTTY paste remain available');

    sent.length = 0;
    clipboardHistory.add('one\ntwo');
    key('H', 'KeyH', 72, true); await frame();
    mount.querySelector<HTMLButtonElement>('.history-list .primary')!.click();
    await frame();
    check(!sent.length && mount.querySelector('.app-dialog[open]'), 'History must not bypass multiline confirmation');
    mount.querySelector<HTMLButtonElement>('.app-dialog .primary')!.click(); await frame();
    check(sent.join('') === 'one\rtwo', 'History selection pastes once');
    scenarios.push('Clipboard history goes through the confirmation dialog');

    sent.length = 0;
    const job = { id: 'another-tab', request: 'test-drop', file: 'two', number: 2, count: 2,
      size: 9, sent: 9, done: true, paths: ['one two', 'three'] };
    drop!(job);
    drop!({ ...job, id: item.id, done: false });
    check(!sent.length, 'Another tab or partial upload must not send any input');
    drop!({ ...job, id: item.id }); await frame();
    check(sent.join('') === "'one two' 'three' ", 'Only quoted paths may reach the original tab, without Enter');
    scenarios.push('Native file drop results are routed to their destination without submitting');
    return scenarios;
  } finally {
    root.unmount(); mount.remove(); t.dispose();
    window.runtime = runtime;
    clipboardHistory.clear();
    localStorage.removeItem('nohop.copy.v1');
    localStorage.removeItem('nohop.copy.v2');
    Object.assign(desktop, original);
  }
}
