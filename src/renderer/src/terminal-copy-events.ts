import type { Terminal } from '@xterm/xterm';
import { bufferPoint, bufferSnapshot, lineSpan, remoteCopyText, selectionText, type CopyOptions } from './terminal-copy';
import type { Snapshot } from './CopyMode';

export interface MenuState { x: number; y: number; selected: string; snapshot: Snapshot; line: string }
interface Handlers {
  history: () => void;
  options: () => CopyOptions;
  copy: (value: string) => Promise<boolean>;
  paste: (plain?: boolean) => void;
  pasteText: (value: string) => void;
  image: (file: File) => void;
  open: (snapshot: Snapshot) => void;
  menu: (state: MenuState | null) => void;
  remote: (text: string) => void;
  hint: (message: string) => void;
  pinned: (text: string) => void;
}

// Selection coordinates alone point at different characters after a TUI redraw.
// Take a text copy when selection finishes, independent of the OS clipboard.
export function bindCopyEvents(t: Terminal, surface: HTMLElement, handlers: Handlers) {
  const controller = new AbortController();
  const capture = { capture: true, signal: controller.signal };
  let frozen: { text: string } | null = null;
  let pinned = false;
  let frame = 0;
  let dragging = false;
  let column = false;
  let holdingCopy = false;
  let replay = false;
  let stopped = false;
  let lastHint = -Infinity;

  const read = () => selectionText(t, handlers.options().joinWrapped, column);
  const current = () => frozen?.text ?? read();
  const unpin = () => {
    if (pinned) handlers.pinned('');
    pinned = false; frozen = null;
  };
  const clear = () => { unpin(); t.clearSelection(); };
  const remember = () => {
    const text = read();
    if (frozen?.text !== text) frozen = t.hasSelection() ? { text } : null;
  };
  const change = t.onSelectionChange(() => {
    if (!t.hasSelection()) { if (!pinned) frozen = null; }
    else if (!dragging) { if (pinned) unpin(); remember(); }
  });
  // Don't highlight unrelated characters when an application redraws the selected cells.
  const parsed = t.onWriteParsed(() => {
    if (!frozen || pinned || dragging || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!dragging && frozen?.text && frozen.text !== read()) {
        pinned = true;
        handlers.pinned(frozen.text.slice(0, 64));
        t.clearSelection();
      }
    });
  });
  const key = t.onKey(() => { if (pinned) unpin(); });
  const copy = (value = current()) => {
    const saved = frozen;
    void handlers.copy(value).then(ok => {
      if (ok && !controller.signal.aborted && !dragging && frozen === saved && handlers.options().clearAfterCopy) clear();
    });
  };
  const snapshot = (point?: { col: number; row: number }): Snapshot => {
    const join = handlers.options().joinWrapped;
    const b = t.buffer.active;
    return { ...bufferSnapshot(t, join, point ?? { col: b.cursorX, row: b.baseY + b.cursorY }), join };
  };
  const open = () => handlers.open(snapshot());
  const ctrlC = () => {
    if (!handlers.options().smartCtrlC || !(frozen || t.hasSelection())) return false;
    copy(); return true;
  };
  const keyHandler = (event: KeyboardEvent) => {
    if (event.type === 'keyup' && event.code === 'KeyC') holdingCopy = false;
    if (event.type !== 'keydown' || event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey) return true;
    const ctrl = event.ctrlKey, shift = event.shiftKey;
    if (event.key === 'Escape' && (frozen || t.hasSelection())) clear();
    else if (ctrl && shift && event.code === 'Space') open();
    else if (ctrl && shift && event.code === 'KeyH') handlers.history();
    else if (ctrl && (event.code === 'Insert' || (shift && event.code === 'KeyC'))) copy();
    else if (ctrl && event.code === 'KeyC' && ((event.repeat && holdingCopy) || ctrlC())) holdingCopy = true;
    else if (shift && (event.code === 'Insert' || (ctrl && event.code === 'KeyV'))) handlers.paste();
    else return true;
    event.preventDefault(); event.stopPropagation(); return false;
  };
  t.attachCustomKeyEventHandler(keyHandler);

  surface.addEventListener('mousedown', e => {
    if (e.button === 2) {
      // Stop xterm from forwarding the right click and clearing a forced selection.
      e.stopImmediatePropagation(); e.preventDefault(); return;
    }
    if (e.button !== 0) return;
    unpin();
    if (t.modes.mouseTrackingMode !== 'none' && !e.shiftKey) {
      if (performance.now() - lastHint > 15000) {
        handlers.hint('按住 Shift 拖动可选择终端文字'); lastHint = performance.now();
      }
      return;
    }
    dragging = true; column = e.altKey;
  }, capture);
  window.addEventListener('mouseup', e => {
    if (!dragging || e.button !== 0) return;
    dragging = false; remember();
    if (current() && handlers.options().autoCopy) copy();
  }, capture);
  window.addEventListener('blur', () => { dragging = false; holdingCopy = false; }, { signal: controller.signal });
  surface.addEventListener('copy', e => {
    if (!current()) return;
    e.preventDefault(); e.stopImmediatePropagation();
    copy();
  }, capture);
  surface.addEventListener('paste', e => {
    const data = e.clipboardData;
    if (!data) return;
    const image = Array.from(data.items ?? []).find(item => item.type.startsWith('image/'))?.getAsFile();
    const text = data.getData('text/plain');
    if (!image && !text) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (image) handlers.image(image);
    else handlers.pasteText(text);
  }, capture);

  let touch: { x: number; y: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let longPress = false;
  const cancelTouch = () => { clearTimeout(timer); touch = null; };
  surface.addEventListener('touchstart', e => {
    cancelTouch(); longPress = false;
    if (e.touches.length !== 1) return;
    const { clientX: x, clientY: y } = e.touches[0];
    touch = { x, y };
    timer = setTimeout(() => {
      touch = null; longPress = true;
      handlers.open({ ...snapshot(bufferPoint(t, x, y)), touch: true });
    }, 480);
  }, { ...capture, passive: true });
  surface.addEventListener('touchmove', e => {
    if (longPress) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (touch && (e.touches.length !== 1 || Math.hypot(touch.x - e.touches[0].clientX, touch.y - e.touches[0].clientY) > 8)) cancelTouch();
  }, { ...capture, passive: false });
  surface.addEventListener('touchend', e => {
    if (longPress) e.preventDefault();
    cancelTouch(); longPress = false;
  }, { ...capture, passive: false });
  surface.addEventListener('touchcancel', () => { cancelTouch(); longPress = false; }, capture);
  surface.addEventListener('contextmenu', e => {
    e.preventDefault(); e.stopImmediatePropagation();
    if (touch || longPress || (e as PointerEvent).pointerType === 'touch') return;
    const selected = current(), mode = handlers.options().rightClick;
    if (!e.shiftKey && mode === 'putty') { handlers.paste(); return; }
    if (!e.shiftKey && mode === 'smart' && selected) { copy(selected); t.focus(); return; }
    const data = snapshot(bufferPoint(t, e.clientX, e.clientY));
    const line = lineSpan(data.text, data.offset);
    handlers.menu({ x: e.clientX, y: e.clientY, selected, snapshot: data, line: data.text.slice(line.start, line.end) });
  }, capture);
  const osc = t.parser.registerOscHandler(52, data => {
    if (!stopped && !replay) {
      const text = remoteCopyText(data);
      if (text) handlers.remote(text);
    }
    return true;
  });
  return {
    copy, ctrlC, open, clear, hasSelection: () => !!frozen || t.hasSelection(),
    startReplay() { replay = true; },
    finishReplay() { replay = false; },
    stop() { stopped = true; },
    dispose() {
      controller.abort(); cancelTouch(); cancelAnimationFrame(frame);
      osc.dispose(); change.dispose(); parsed.dispose(); key.dispose();
    },
  };
}

export function openCopyMode(id: string) {
  window.dispatchEvent(new CustomEvent('nohop:copy-mode', { detail: id }));
}
