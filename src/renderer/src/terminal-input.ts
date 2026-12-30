import type { Terminal } from '@xterm/xterm';

export type DraftAction = 'fill' | 'send' | 'queue';

export function pasteDraft(terminal: Terminal, text: string, action: DraftAction) {
  // Only queue an explicitly confirmed paste. Without bracketed paste, a
  // newline in the draft could submit the current input before Tab arrives.
  if (action === 'queue' && (!terminal.modes.bracketedPasteMode || terminal.options.ignoreBracketedPasteMode)) return false;
  terminal.paste(text);
  if (action !== 'fill') terminal.input(action === 'queue' ? '\t' : '\r', true);
  return true;
}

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
  let handledKey: string | undefined;
  let commit: { text: string; length: number } | undefined;
  let compStart = 0;
  let lastValue = textarea.value;

  const isImeProcessKey = (event: KeyboardEvent) =>
    event.keyCode === 229 || event.key === 'Process' || event.key === 'Unidentified' ||
    (event.keyCode === 0 && !event.key.startsWith('UIKeyInput'));
  const isTabKey = (event: KeyboardEvent) =>
    event.key === 'Tab' || event.key === 'ISO_Left_Tab' || event.code === 'Tab' || event.keyCode === 9;
  const isTextInsert = (inputType: string | undefined) =>
    !inputType || inputType === 'insertText' || inputType === 'insertCompositionText' ||
    inputType === 'insertFromComposition' || inputType === 'insertReplacementText';
  const insertedText = (input: InputEvent) => {
    if (typeof input.data === 'string' && input.data.length > 0) return input.data;
    const value = textarea.value;
    if (value === lastValue) return '';
    let start = 0;
    let end = value.length;
    let prevEnd = lastValue.length;
    while (start < end && start < prevEnd && value[start] === lastValue[start]) start++;
    while (end > start && prevEnd > start && value[end - 1] === lastValue[prevEnd - 1]) {
      end--;
      prevEnd--;
    }
    return value.slice(start, end);
  };

  const position = () => {
    if (!composing || !view) return;
    // xterm keeps the hidden textarea aligned with its cursor.
    const { left, top, height, lineHeight } = textarea.style;
    Object.assign(view.style, { left, top, height, lineHeight,
      fontFamily: terminal.options.fontFamily, fontSize: `${terminal.options.fontSize}px` });
  };
  const render = terminal.onRender(position);
  const key = terminal.onKey(({ key: value }) => {
    handledKey = value;
    lastValue = textarea.value;
  });
  const clear = () => {
    composing = false;
    commit = undefined;
    view?.classList.remove('active');
    if (view) view.textContent = '';
  };

  surface.addEventListener('keydown', event => {
    if (event.target !== textarea) return;
    commit = undefined;
    handledKey = undefined;
    lastValue = textarea.value;
    if (!composing && !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey && isTabKey(event)) {
      // Keep Tab / Shift+Tab inside the terminal even when Linux WebKitGTK or
      // an active IME reports ISO_Left_Tab / Process / Unidentified / keyCode 0.
      imeKey = undefined;
      event.preventDefault();
      if (event.keyCode !== 9 || isImeProcessKey(event)) {
        event.stopPropagation();
        hooks.keydown(event);
        terminal.input(event.shiftKey || event.key === 'ISO_Left_Tab' ? '\x1b[Z' : '\t', true);
      } else {
        hooks.keydown(event);
      }
      return;
    }
    if (composing || event.isComposing) imeKey = 'candidate';
    else if (isImeProcessKey(event)) imeKey = 'process';
    else imeKey = undefined;
    // Enter and arrows can belong to the candidate window. Do not cancel
    // the native default action, just keep them out of xterm's key handler.
    if (imeKey) event.stopPropagation();
    else hooks.keydown(event);
  }, capture);
  surface.addEventListener('keypress', event => {
    if (event.target === textarea && (imeKey || composing || event.isComposing)) event.stopPropagation();
  }, capture);
  surface.addEventListener('keyup', () => { imeKey = undefined; handledKey = undefined; }, capture);

  surface.addEventListener('compositionstart', event => {
    if (event.target !== textarea) return;
    event.stopPropagation();
    commit = undefined;
    compStart = textarea.value.length;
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
    const wasComposing = composing;
    const text = event.data || (wasComposing && textarea.value.length > compStart ? textarea.value.slice(compStart) : '');
    if (!wasComposing && !text) return;
    clear();
    lastValue = textarea.value;
    if (text) {
      commit = { text, length: textarea.value.length };
      hooks.textInput('insertCompositionText');
      terminal.input(text, true);
    } else hooks.repaint();
  }, capture);
  surface.addEventListener('input', event => {
    if (event.target !== textarea) return;
    const input = event as InputEvent;
    const last = commit;
    commit = undefined;
    const text = isTextInsert(input.inputType) ? insertedText(input) : '';
    lastValue = textarea.value;
    // Some WebViews also report the committed edit as insertText / insertFromComposition.
    // A new keystroke or another insertion, even of identical text, is independent.
    if (composing || (last && isTextInsert(input.inputType) &&
        text === last.text && textarea.value.length === last.length)) {
      event.stopPropagation();
      return;
    }
    if (handledKey !== undefined && text === handledKey) {
      handledKey = undefined;
      if (isTextInsert(input.inputType)) event.stopPropagation();
      return;
    }
    handledKey = undefined;
    hooks.textInput(input.inputType || 'insertText');
    if (isTextInsert(input.inputType) && text) {
      // Linux WebKitGTK (IBus/Fcitx5) commits Chinese punctuation via input
      // without composition (often insertFromComposition, null data, keyCode 0,
      // isComposing true or while Shift is held). Forward it here so xterm's
      // _inputEvent cannot drop it on _keyDownSeen or inputType checks.
      event.stopPropagation();
      terminal.input(text, true);
      return;
    }
    if (imeKey !== 'process') return;
    // Soft-keyboard edits can arrive without composition.
    event.stopPropagation();
    if (input.inputType === 'deleteContentBackward') terminal.input('\x7f', true);
    else if (input.inputType === 'insertLineBreak') terminal.input('\r', true);
  }, capture);
  surface.addEventListener('focusout', () => { imeKey = undefined; handledKey = undefined; lastValue = textarea.value; clear(); }, capture);
  return {
    get composing() { return composing; },
    dispose() { controller.abort(); render.dispose(); key.dispose(); clear(); },
  };
}
