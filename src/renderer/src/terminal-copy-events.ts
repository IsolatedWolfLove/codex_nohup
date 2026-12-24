import type { Terminal } from '@xterm/xterm';
import { bufferPoint, bufferSnapshot, lineSpan, remoteCopyText, selectionText, type CopyOptions } from './terminal-copy';
import type { Snapshot } from './CopyMode';
import { screenDrag } from './terminal-drag';
import { bindLongPress } from './terminal-long-press';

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
  let appDrag: ReturnType<typeof screenDrag> | undefined;
  let nativeSelection: ReturnType<typeof screenDrag>['originalSelection'] | undefined;
  let replayingClick = false;
  let column = false;
  let holdingCopy = false;
  let replay = false;
  let stopped = false;
  let lastHint = -Infinity;

  const read = () => selectionText(t, handlers.options().joinWrapped, column);
  const current = () => frozen?.text ?? read();
  const hasSelection = () => !!frozen || t.hasSelection();
  const unpin = () => {
    if (pinned) handlers.pinned('');
    pinned = false; frozen = null;
  };
  const clear = () => { unpin(); t.clearSelection(); };
  const remember = () => {
    const text = read();
    if (frozen?.text !== text) frozen = t.hasSelection() ? { text } : null;
  };
  const pin = () => {
    if (!frozen?.text || pinned) return;
    pinned = true;
    handlers.pinned(frozen.text.slice(0, 64));
    t.clearSelection();
  };
  const change = t.onSelectionChange(() => {
    if (dragging || pinned) return;
    if (t.hasSelection()) remember();
    else if (frozen?.text) pin(); // xterm clears selections on resize or mouse-mode changes
  });
  // Don't highlight unrelated characters when an application redraws the selected cells.
  const parsed = t.onWriteParsed(() => {
    if (!frozen || pinned || dragging || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!dragging && frozen?.text && frozen.text !== read()) {
        pin();
      }
    });
  });
  const key = t.onKey(unpin);
  const copy = (value = current(), clearOnSuccess = handlers.options().clearAfterCopy) => {
    const saved = frozen;
    void handlers.copy(value).then(ok => {
      if (ok && clearOnSuccess && !controller.signal.aborted && !dragging && frozen === saved) clear();
    });
  };
  const snapshot = (point?: { col: number; row: number }): Snapshot => {
    const join = handlers.options().joinWrapped;
    const b = t.buffer.active;
    return { ...bufferSnapshot(t, join, point ?? { col: b.cursorX, row: b.baseY + b.cursorY }), join,
      screenFirst: t.modes.mouseTrackingMode !== 'none' || b.type === 'alternate' };
  };
  const open = () => handlers.open(snapshot());
  const ctrlC = () => {
    if (!handlers.options().smartCtrlC || !hasSelection()) return false;
    copy(); return true;
  };
  const keyHandler = (event: KeyboardEvent) => {
    if (event.type === 'keyup' && event.code === 'KeyC') holdingCopy = false;
    if (event.type !== 'keydown' || event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey) return true;
    const ctrl = event.ctrlKey, shift = event.shiftKey;
    if (event.key === 'Escape' && hasSelection()) clear();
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
    if (replayingClick) return;
    if (e.button === 2) {
      // Stop xterm from forwarding the right click and clearing a forced selection.
      e.stopImmediatePropagation(); e.preventDefault(); return;
    }
    if (e.button !== 0) return;
    unpin();
    nativeSelection = undefined;
    const mouseApp = t.modes.mouseTrackingMode !== 'none';
    if (mouseApp && !e.altKey && !e.ctrlKey && !e.metaKey && e.detail <= 1 &&
        (e.shiftKey || handlers.options().dragInApps)) {
      e.preventDefault(); e.stopImmediatePropagation();
      dragging = true; column = false;
      appDrag = screenDrag(t, e, handlers.options().joinWrapped);
      t.clearSelection(); t.focus();
      return;
    }
    if (mouseApp && !e.shiftKey) {
      if (performance.now() - lastHint > 15000) {
        handlers.hint('按住 Shift 拖动可选择终端文字'); lastHint = performance.now();
      }
      return;
    }
    dragging = true; column = e.altKey;
    if (!column && !e.shiftKey && e.detail <= 1) {
      nativeSelection = screenDrag(t, e, handlers.options().joinWrapped).originalSelection;
    }
  }, capture);
  window.addEventListener('mousemove', e => {
    if (!appDrag) return;
    e.preventDefault(); e.stopImmediatePropagation();
    appDrag.select(e);
  }, capture);
  window.addEventListener('mouseup', e => {
    if (!dragging || e.button !== 0) return;
    if (appDrag) {
      const { down, select } = appDrag;
      const text = select(e);
      appDrag = undefined;
      dragging = false;
      // A click still belongs to the TUI. Replay only its press, before
      // the original release reaches xterm's document mouseup handler.
      if (text === undefined && !down.shiftKey && t.modes.mouseTrackingMode !== 'none') {
        replayingClick = true;
        try {
          t.element?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true,
            button: 0, buttons: 1, clientX: down.clientX, clientY: down.clientY, detail: down.detail }));
        } finally { replayingClick = false; }
        return;
      }
      e.preventDefault(); e.stopImmediatePropagation();
      frozen = text ? { text } : null;
      if (text && text !== read()) pin();
    } else {
      const original = nativeSelection?.();
      nativeSelection = undefined;
      dragging = false;
      if (original && original !== read()) { frozen = { text: original }; pin(); }
      else remember();
    }
    if (current() && handlers.options().autoCopy) copy();
  }, capture);
  window.addEventListener('blur', () => {
    appDrag = undefined; nativeSelection = undefined; dragging = false; holdingCopy = false;
  }, { signal: controller.signal });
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

  const touchMenu = bindLongPress(surface, controller.signal, (x, y) => snapshot(bufferPoint(t, x, y)), handlers.open);
  surface.addEventListener('contextmenu', e => {
    e.preventDefault(); e.stopImmediatePropagation();
    if (touchMenu(e)) return;
    const mode = handlers.options().rightClick;
    if (e.button === 2 && !e.shiftKey && mode !== 'menu') {
      if (dragging) return;
      if (mode === 'putty') handlers.paste();
      // A selection of blank cells must never fall through to paste.
      else if (hasSelection()) { copy(current(), true); t.focus(); }
      else handlers.paste(true); // Only explicit paste actions may upload a screenshot.
      return;
    }
    const selected = current();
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
    copy, ctrlC, open, clear, hasSelection,
    startReplay() { replay = true; },
    finishReplay() { replay = false; },
    stop() { stopped = true; },
    dispose() {
      controller.abort(); cancelAnimationFrame(frame);
      osc.dispose(); change.dispose(); parsed.dispose(); key.dispose();
    },
  };
}

export function openCopyMode(id: string) {
  window.dispatchEvent(new CustomEvent('nohop:copy-mode', { detail: id }));
}
