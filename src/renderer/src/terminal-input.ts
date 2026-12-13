import type { Terminal } from '@xterm/xterm';

// xterm 6 schedules a textarea diff for each Process key (229) and another
// read at compositionend. Overlapping reads can send the same suffix twice.
// Let the browser edit the textarea, but give each IME edit one sender.
export function bindTerminalInput(terminal: Terminal, surface: HTMLElement, hooks: {
  keydown: (event: KeyboardEvent) => void;
  textInput: (inputType: string) => void;
  repaint: () => void;
}) {
  const textarea = terminal.textarea!;
  const view = surface.querySelector<HTMLElement>('.composition-view');
  const controller = new AbortController();
  const capture = { capture: true, signal: controller.signal };
  let composing = false;
  let imeKey: 'candidate' | 'process' | undefined;
  let commit: { text: string; length: number } | undefined;

  const position = () => {
    if (!composing || !view) return;
    // xterm keeps the hidden textarea aligned with its cursor.
    const { left, top, height, lineHeight } = textarea.style;
    Object.assign(view.style, { left, top, height, lineHeight,
      fontFamily: terminal.options.fontFamily, fontSize: `${terminal.options.fontSize}px` });
  };
  const render = terminal.onRender(position);
  const clear = () => {
    composing = false;
    commit = undefined;
    view?.classList.remove('active');
    if (view) view.textContent = '';
  };

  surface.addEventListener('keydown', event => {
    if (event.target !== textarea) return;
    commit = undefined;
    if (composing || event.isComposing) imeKey = 'candidate';
    else if (event.keyCode === 229 || event.key === 'Process') imeKey = 'process';
    else imeKey = undefined;
    // Enter and arrows can belong to the candidate window. Do not cancel
    // the native default action, just keep them out of xterm's key handler.
    if (imeKey) event.stopPropagation();
    else hooks.keydown(event);
  }, capture);
  surface.addEventListener('keypress', event => {
    if (event.target === textarea && (imeKey || composing || event.isComposing)) event.stopPropagation();
  }, capture);
  surface.addEventListener('keyup', () => { imeKey = undefined; }, capture);

  surface.addEventListener('compositionstart', event => {
    if (event.target !== textarea) return;
    event.stopPropagation();
    commit = undefined;
    if (imeKey) imeKey = 'candidate';
    composing = true;
    view?.classList.add('active');
    position();
    hooks.repaint();
  }, capture);
  surface.addEventListener('compositionupdate', event => {
    if (event.target !== textarea) return;
    event.stopPropagation();
    if (view && composing) view.textContent = event.data;
  }, capture);
  surface.addEventListener('compositionend', event => {
    if (event.target !== textarea) return;
    event.stopPropagation();
    if (!composing) return;
    clear();
    if (event.data) {
      commit = { text: event.data, length: textarea.value.length };
      hooks.textInput('insertCompositionText');
      terminal.input(event.data, true);
    } else hooks.repaint();
  }, capture);
  surface.addEventListener('input', event => {
    if (event.target !== textarea) return;
    const input = event as InputEvent;
    const last = commit;
    commit = undefined;
    // Some WebViews also report the committed edit as insertText. A new
    // keystroke or another insertion, even of identical text, is independent.
    if (composing || input.isComposing || (last && input.inputType === 'insertText' &&
        input.data === last.text && textarea.value.length === last.length)) {
      event.stopPropagation();
      return;
    }
    hooks.textInput(input.inputType);
    if (imeKey !== 'process') return;
    // Punctuation and soft-keyboard edits can arrive without composition.
    event.stopPropagation();
    if (input.inputType === 'insertText' && input.data) terminal.input(input.data, true);
    else if (input.inputType === 'deleteContentBackward') terminal.input('\x7f', true);
    else if (input.inputType === 'insertLineBreak') terminal.input('\r', true);
  }, capture);
  surface.addEventListener('focusout', () => { imeKey = undefined; clear(); }, capture);
  return {
    get composing() { return composing; },
    dispose() { controller.abort(); render.dispose(); clear(); },
  };
}
