import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import '../src/styles.css';
import { bindTerminalPrediction, captureEchoScreen } from '../src/terminal-prediction-view';
import cliEchoes from './cli-echoes.json';
import { bindTerminalScrolling } from '../src/terminal-scrolling';
import { runCopyTests } from './terminal-copy.browser';
import { runAttachmentTests } from './terminal-attachments.browser';
import { runConnectionTests } from './connections.browser';
import { runActivityTests } from './activity.browser';
import { runAIRecoveryTests } from './ai-recovery.browser';
import { runComposerTests } from './composer.browser';
import { runGuideTests } from './guide.browser';
import { runTerminalThroughput } from './terminal-throughput.browser';

declare global { interface Window { runPredictionTests: () => Promise<unknown> } }
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw Error(message); }

window.runPredictionTests = async () => {
  const surface = document.querySelector<HTMLElement>('#term')!;
  const scenarios = await runActivityTests();
  scenarios.push(...await runAIRecoveryTests());
  scenarios.push(...await runComposerTests());
  scenarios.push(...await runCopyTests(surface));
  scenarios.push(...await runAttachmentTests());
  scenarios.push(...await runConnectionTests());
  scenarios.push(...await runGuideTests());
  const terminal = new Terminal({ cols: 80, rows: 20, fontSize: 16, cursorBlink: false, allowTransparency: true,
    theme: { background: '#00000000', foreground: '#d7e0ea' } });
  terminal.open(surface); terminal.focus();
  const sent: string[] = [];
  const errors: string[] = [];
  const binding = bindTerminalPrediction(terminal, surface, async data => { sent.push(data); }, error => errors.push(String(error)), () => true);
  binding.setEnabled(true);
  const output = async (text: string) => {
    binding.write(new TextEncoder().encode(text));
    // A write callback placed after binding.write runs after its observation.
    await new Promise<void>(resolve => terminal.write('\x1b[0m', resolve));
  };
  const predicted = () => Array.from(surface.querySelectorAll('.terminal-predicted-cell')).map(cell => cell.textContent).join('');
  const key = (name: string, keyCode: number, shiftKey = false) => {
    terminal.textarea!.dispatchEvent(new KeyboardEvent('keydown', { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name,
      keyCode, which: keyCode, shiftKey, bubbles: true, cancelable: true }));
    terminal.textarea!.dispatchEvent(new KeyboardEvent('keyup', { key: name, keyCode, bubbles: true }));
  };
  const textarea = terminal.textarea!;
  const insertText = (data: string) => textarea.dispatchEvent(new InputEvent('input', {
    inputType: 'insertText', data, bubbles: true, composed: true,
  }));
  const imeKey = (text: string, inputType = 'insertText') => {
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Process', keyCode: 229, bubbles: true }));
    textarea.value = inputType === 'deleteContentBackward' ? textarea.value.slice(0, -1) : textarea.value + text;
    textarea.dispatchEvent(new InputEvent('input', { inputType, data: text || null, bubbles: true, composed: true }));
    textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'Process', keyCode: 229, bubbles: true }));
  };
  const imeStart = (text: string) => {
    textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    textarea.dispatchEvent(new CompositionEvent('compositionupdate', { data: text, bubbles: true }));
    textarea.value += text;
    textarea.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', data: text,
      isComposing: true, bubbles: true, composed: true }));
  };
  const imeEnd = (text: string) => textarea.dispatchEvent(new CompositionEvent('compositionend', { data: text, bubbles: true }));
  const compose = async (text: string) => {
    imeStart(text);
    imeEnd(text);
    await wait(5);
  };
  await output('$ ');
  key('a', 65);
  check(sent.at(-1) === 'a', 'Real xterm keyboard input must be sent immediately');
  check(!predicted(), 'First unconfirmed character must be hidden');
  await wait(300); await output('a');
  const start = performance.now();
  key('b', 66);
  check(predicted() === 'b', 'Validated input must have an immediate overlay');
  const localLatencyMs = performance.now() - start;
  check(localLatencyMs < 50, `Local display took ${localLatencyMs} ms`);
  check(captureEchoScreen(terminal).cells[3].text === ' ', 'Prediction must not modify xterm buffer');
  terminal.select(0, 0, 5);
  check(terminal.getSelection().trimEnd() === '$ a', 'Selection must not contain unconfirmed input');
  terminal.clearSelection();
  await wait(300); await output('b');
  check(!predicted(), 'Confirmed echo must remove the overlay');
  scenarios.push('300 ms echo delay; immediate display; authoritative buffer and selection unchanged');

  // Confirmed Chinese text must reach xterm and the predictor together.
  await compose('中文');
  check(sent.at(-1) === '中文', 'Chinese commit must be sent once');
  check(predicted() === '中文', 'Chinese commit must predict after prior validation');
  check(surface.querySelectorAll('.terminal-predicted-cell').length === 2, 'CJK must use two wide cells');
  key('Backspace', 8);
  check(predicted() === '中', 'Backspace must delete one pending CJK glyph');
  await output('中文');
  check(predicted() === '  ', 'Pending backspace must mask the acknowledged CJK glyph');
  check(surface.querySelector('.terminal-prediction-mask'), 'Pending backspace must also mask a TUI cursor at the old position');
  await output('\b\b\x1b[K');
  check(!predicted(), 'Wide-character backspace echo must clear prediction');
  scenarios.push('Chinese IME commit, double-width layout and pending backspace');

  await compose('国');
  check(predicted() === '国', 'UTF-8 fragmentation test requires a prediction');
  const encoded = new TextEncoder().encode('国');
  binding.write(encoded.subarray(0, 1));
  await wait(20);
  check(predicted() === '国', 'An incomplete UTF-8 codepoint must not cancel prediction');
  await wait(100);
  binding.write(encoded.subarray(1));
  await wait(20);
  check(!predicted(), 'A reassembled UTF-8 echo must confirm the wide glyph');
  scenarios.push('UTF-8 CJK echo split across transport packets');

  const beforeControls = sent.length;
  key('Tab', 9); key('Tab', 9, true); key('x', 88); key('Enter', 13);
  await wait(1);
  check(JSON.stringify(sent.slice(beforeControls)) === JSON.stringify(['\t', '\x1b[Z', 'x', '\r']), 'Tab, Shift+Tab, text and Enter must preserve bytes and order');
  check(!predicted(), 'Control boundaries must suppress following predictions');
  await output('\r\nPassword: ');
  key('s', 83); key('e', 69);
  check(!predicted(), 'A new non-echoing password prompt must never validate');
  await output('\r\x1b[K\x1b[8mhidden\x1b[0m');
  check(!captureEchoScreen(terminal).editable, 'SGR concealed cells must not be eligible for prediction');
  binding.reset();
  scenarios.push('Tab and Shift+Tab transparency, following input order, password transition');

  // tmux attaches on the alternate buffer. A TUI can redraw the entire input
  // line without echoing contiguous raw input bytes.
  await output('\x1b[?1049h\x1b[2J\x1b[H> ');
  key('a', 65); await wait(100); await output('\r\x1b[K> a');
  key('b', 66);
  check(predicted() === 'b', 'Alternate-screen TUI must be eligible');
  await output('\r\x1b[K\x1b[36m> ab\x1b[0m');
  check(!predicted(), 'ANSI whole-line redraw must confirm the prediction');
  // A terminal-generated DSR reply must not be treated as user input.
  await output('\x1b[6n');
  await wait(1);
  check(sent.at(-1)?.endsWith('R'), 'DSR response must still reach the PTY');
  key('c', 67);
  check(predicted() === 'c', 'DSR must not reset a validated user-input phase');
  await output('\r\x1b[K> unexpected');
  check(!predicted(), 'Conflicting TUI redraw must clear prediction');
  scenarios.push('Alternate screen, ANSI whole-line redraw, DSR passthrough and conflicting redraw');

  key('d', 68); await wait(100); await output('d');
  key('e', 69);
  check(predicted() === 'e', 'Fresh confirmed input must restore prediction');
  binding.setEnabled(false);
  check(!predicted() && !surface.classList.contains('has-prediction'), 'Off switch must restore the real cursor');
  binding.setEnabled(true);
  key('f', 70);
  check(!predicted(), 'Re-enabling must require fresh confirmation');
  await output('f');
  key('g', 71);
  terminal.resize(79, 20);
  check(!predicted(), 'Resize must clear prediction');
  scenarios.push('Off switch, re-enable warmup, resize cleanup');

  binding.reset();
  await output('\r\x1b[K> ');
  key('a', 65); await wait(100); await output('a');
  key('b', 66);
  check(predicted() === 'b', 'Timeout test requires a visible prediction');
  await wait(1100);
  check(!predicted(), 'Stale predictions must expire without output');
  check(errors.length === 0, `Unexpected transport errors: ${errors.join(', ')}`);
  scenarios.push('Stale prediction timeout without any remote response');

  binding.reset();
  await output('\x1b[?1049h\x1b[2J\x1b[H> ');
  key('a', 65); await wait(100); await output('a');
  key('b', 66);
  check(predicted() === 'b', 'History test requires a visible prediction');
  let scrollCalls = 0;
  const scroller = bindTerminalScrolling(terminal, surface, 'tmux', 'test', {
    getTerminalScrollState: async () => ({ lines: 20, position: 20, rows: 20 }),
    scrollTerminal: async () => { scrollCalls++; return { lines: 20, position: 19, rows: 20 }; },
  }, state => { if (state.position < state.lines) binding.reset(true); }, error => { throw error; }, () => true);
  surface.dispatchEvent(new WheelEvent('wheel', { deltaY: -30, bubbles: true, cancelable: true }));
  check(!predicted(), 'Wheel capture must clear prediction before scroller stops propagation');
  await wait(10);
  check(scrollCalls === 1, 'Prediction must not interfere with remote history scrolling');
  scroller.dispose();
  scenarios.push('Immediate cleanup before tmux history scrolling consumes wheel events');

  // Keep the textarea between keystrokes, as a native IME does. Check the
  // actual writes, including any delayed xterm callbacks after the next key.
  for (const enabled of [false, true]) {
    binding.setEnabled(enabled);
    const before = sent.length;
    imeStart('个bug，');
    await wait(5);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, isComposing: true, bubbles: true }));
    imeEnd('个bug，');
    textarea.dispatchEvent(new InputEvent('input', { inputType: 'insertLineBreak', bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
    await wait(5);
    imeKey('“'); imeKey('”');
    await wait(5);
    imeStart('面的'); imeEnd('面的');
    key('Enter', 13);
    await wait(5);
    const actual = sent.slice(before).join('');
    check(actual === '个bug，“”面的\r', `IME confirmation, punctuation and Enter sent ${JSON.stringify(actual)}`);
  }
  scenarios.push('IME confirmation, rapid punctuation and immediate Enter with prediction off and on');

  const beforeCandidates = sent.length;
  imeStart('面的“”');
  await wait(5);
  check(surface.querySelector('.composition-view.active')?.textContent === '面的“”', 'Preedit should remain visible');
  key('ArrowDown', 40);
  check(sent.length === beforeCandidates, 'Navigating IME candidates must not send the preedit or an arrow');
  imeEnd('面的“”');
  insertText('面的“”'); // Same DOM edit reported again after compositionend.
  check(!surface.querySelector('.composition-view.active'), 'Commit should close the preedit');
  imeStart('取消');
  textarea.value = textarea.value.slice(0, -2);
  imeEnd('');
  imeStart('面的“”'); imeEnd('面的“”');
  imeKey('，'); imeKey('，');
  key('Enter', 13);
  await wait(5);
  const candidates = sent.slice(beforeCandidates).join('');
  check(candidates === '面的“”面的“”，，\r', `Intentional repeats and cancellation sent ${JSON.stringify(candidates)}`);
  scenarios.push('IME candidate navigation, trailing input event, cancellation and intentional repeats');

  const beforeSoftKeys = sent.length;
  imeKey('，'); imeKey('', 'deleteContentBackward'); imeKey('。'); imeKey('', 'insertLineBreak');
  await wait(5);
  check(sent.slice(beforeSoftKeys).join('') === '，\x7f。\r', 'Soft keyboard edits must preserve order and send a single Enter');
  scenarios.push('Soft keyboard punctuation, backspace and Enter');

  // Linux WebKitGTK (IBus/Fcitx5) commits Chinese punctuation without
  // composition, often with keyCode 0, Shift held, early keyup, empty/
  // insertFromComposition inputType, isComposing true or null data.
  const beforeLinuxPunct = sent.length;
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: '，', keyCode: 0, bubbles: true }));
  textarea.value += '，';
  textarea.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition', data: '，', isComposing: true, bubbles: true, composed: true }));
  textarea.dispatchEvent(new KeyboardEvent('keyup', { key: '，', keyCode: 0, bubbles: true }));
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Unidentified', keyCode: 0, bubbles: true }));
  textarea.value += '。';
  textarea.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: null, bubbles: true, composed: true }));
  textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'Unidentified', keyCode: 0, bubbles: true }));
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', keyCode: 16, shiftKey: true, bubbles: true }));
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Process', keyCode: 229, shiftKey: true, bubbles: true }));
  textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', keyCode: 16, bubbles: true }));
  textarea.value += '？';
  insertText('？');
  textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'Process', keyCode: 229, bubbles: true }));
  textarea.value += '！';
  textarea.dispatchEvent(new InputEvent('input', { inputType: '', data: '！', bubbles: true, composed: true }));
  // Shift+Tab with IME/Linux keyCode 229 or 0 must stay in the terminal and send CSI Z.
  const shiftTabIme = new KeyboardEvent('keydown', { key: 'Process', code: 'Tab', keyCode: 229, shiftKey: true, bubbles: true, cancelable: true });
  textarea.dispatchEvent(shiftTabIme);
  check(shiftTabIme.defaultPrevented, 'Shift+Tab with IME keyCode 229 must call preventDefault');
  const shiftTabLinux = new KeyboardEvent('keydown', { key: 'Unidentified', code: 'Tab', keyCode: 0, shiftKey: true, bubbles: true, cancelable: true });
  textarea.dispatchEvent(shiftTabLinux);
  check(shiftTabLinux.defaultPrevented, 'Shift+Tab with keyCode 0 must call preventDefault');
  // A regular key already handled by xterm must not be sent twice if input also fires.
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', keyCode: 65, which: 65, bubbles: true, cancelable: true }));
  textarea.value += 'a';
  insertText('a');
  textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', keyCode: 65, bubbles: true }));
  await wait(5);
  const linuxPunct = sent.slice(beforeLinuxPunct).join('');
  check(linuxPunct === '，。？！\x1b[Z\x1b[Za', `Linux WebKitGTK punctuation/Shift+Tab sent ${JSON.stringify(linuxPunct)}`);
  scenarios.push('Linux WebKitGTK Chinese punctuation, Shift+Tab and deduplicated key input');

  // Real PTY captures: input was typed into the named CLI versions; no network
  // request or account is needed to replay these deterministic render traces.
  terminal.resize(80, 24);
  for (const fixture of cliEchoes) {
    binding.reset();
    await output(fixture.initial);
    key('a', 65); await wait(100); await output(fixture.echoes[0].output);
    key('b', 66);
    check(predicted() === 'b', `${fixture.name} must predict after its real first echo`);
    await wait(100); await output(fixture.echoes[1].output);
    check(!predicted(), `${fixture.name} must confirm its actual redraw`);
    await compose('中文');
    check(predicted() === '中文', `${fixture.name} must predict committed Chinese`);
    await output(fixture.echoes[2].output);
    check(!predicted(), `${fixture.name} must match its actual Chinese cell positions`);
    key('Tab', 9);
    check(!predicted(), `${fixture.name} Tab must be a prediction boundary`);
    scenarios.push(`${fixture.name} ${fixture.version} real PTY replay: English, Chinese and Tab boundary`);
  }

  const extraSurface = document.createElement('div');
  extraSurface.className = 'terminal-surface';
  document.body.append(extraSurface);
  const extraTerminal = new Terminal({ cols: 40, rows: 5 });
  extraTerminal.open(extraSurface);
  let extraSends = 0;
  let extraFailures = 0;
  const extraBinding = bindTerminalPrediction(extraTerminal, extraSurface, async () => {
    extraSends++; throw Error('simulated disconnect');
  }, () => { extraFailures++; }, () => true);
  extraBinding.setEnabled(true);
  extraTerminal.input('first', true); extraTerminal.input('queued', true);
  await wait(1);
  check(extraSends === 1 && extraFailures === 1, 'Failed writes must drop queued input');
  extraBinding.stop(); extraBinding.setEnabled(true);
  extraTerminal.input('after disconnect', true);
  check(extraSends === 1, 'A disconnected terminal must stop sending even if its setting changes');
  extraBinding.dispose();
  extraTerminal.input('after disposal', true);
  extraBinding.write(new TextEncoder().encode('late output'));
  check(extraSends === 1 && !extraSurface.querySelector('.terminal-prediction'), 'Disposal must remove input listeners and the overlay');
  extraTerminal.dispose(); extraSurface.remove();
  scenarios.push('Transport failure, queued input discard and disposal with late events');

  // Verify that continuing a burst doesn't rebuild the first glyph or force
  // another screen measurement, including when xterm redraws its cursor.
  binding.reset(); await output('\r\x1b[K> ');
  key('a', 65); await wait(100); await output('a');
  const bounds = surface.getBoundingClientRect.bind(surface);
  let measurements = 0;
  surface.getBoundingClientRect = () => { measurements++; return bounds(); };
  key('b', 66);
  const firstTile = surface.querySelector('.terminal-predicted-cell');
  for (const char of 'cdefghijklmnop') key(char, char.toUpperCase().charCodeAt(0));
  await wait(30);
  surface.getBoundingClientRect = bounds;
  check(predicted() === 'bcdefghijklmnop' && surface.querySelector('.terminal-predicted-cell') === firstTile,
    'Burst typing should retain the original preview cell');
  check(measurements === 1, `Expected a single preview measurement per burst, got ${measurements}`);
  await output('bcdefghijklmnop');
  check(!predicted(), 'The batched echo must clear the entire preview');
  scenarios.push('15 pending characters reuse cells with one layout measurement');

  const throughput = await runTerminalThroughput();
  scenarios.push('1 MiB ANSI and CJK stream parsed by xterm with the DOM renderer');

  // Leave a representative Chinese overlay visible for screenshot inspection.
  binding.reset(); await output('\r\x1b[K> ');
  key('a', 65); await wait(100); await output('a');
  await compose('你好，世界');
  check(predicted() === '你好，世界', 'Repeated IME sessions must retain a validated phase');
  await wait(30);
  const result = { passed: scenarios.length, localLatencyMs: Math.round(localLatencyMs * 100) / 100, throughput, scenarios };
  document.querySelector('#result')!.textContent = JSON.stringify(result, null, 2);
  // The runner closes the page immediately after its screenshot; cleanup is
  // also exercised explicitly without leaving handlers/timers on a dead xterm.
  window.addEventListener('pagehide', () => { binding.dispose(); terminal.dispose(); }, { once: true });
  return result;
};
