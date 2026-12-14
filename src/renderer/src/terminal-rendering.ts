import type { Terminal } from '@xterm/xterm';

export type RendererMode = 'auto' | 'dom' | 'webgl';

interface SimpleWrite { row: number; col: number; length: number; base: number; cols: number; rows: number }

// A WebView can miss damage from cursor-only/erase sequences. Keep the full
// repaint fallback for all writes except verified single-row ASCII output.
export function bindTerminalRendering(
  terminal: Pick<Terminal, 'onWriteParsed' | 'refresh' | 'rows'> & Partial<Pick<Terminal, 'buffer' | 'cols'>>,
  isVisible: () => boolean,
) {
  let frame: number | null = null;
  let disposed = false;
  let hint: SimpleWrite | null | undefined;
  let first = Infinity;
  let last = -1;
  const schedule = (from: number, to: number) => {
    if (disposed || !isVisible()) return;
    first = Math.min(first, from);
    last = Math.max(last, to);
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const start = first, end = last;
      first = Infinity; last = -1;
      if (!disposed && isVisible()) terminal.refresh(Math.max(0, start), Math.min(end, terminal.rows - 1));
    });
  };
  const refresh = () => schedule(0, Infinity);
  const parsed = terminal.onWriteParsed(() => {
    const write = hint;
    hint = undefined;
    if (disposed || !isVisible()) return;
    const b = terminal.buffer?.active;
    if (write && b?.type === 'normal' && b.baseY === write.base && b.viewportY === write.base &&
        b.cursorY === write.row && b.cursorX === write.col + write.length &&
        terminal.cols === write.cols && terminal.rows === write.rows) {
      schedule(write.row - 1, write.row + 1);
    } else refresh();
  });
  return {
    refresh,
    observe(data: Uint8Array) {
      const b = terminal.buffer?.active;
      if (hint !== undefined || !isVisible() || b?.type !== 'normal' || b.viewportY !== b.baseY ||
          !terminal.cols || !data.length || data.length > 64 || b.cursorX + data.length >= terminal.cols ||
          !data.every(byte => byte >= 32 && byte < 127)) {
        hint = null;
        return;
      }
      hint = { row: b.cursorY, col: b.cursorX, length: data.length, base: b.baseY, cols: terminal.cols, rows: terminal.rows };
    },
    dispose() {
      disposed = true;
      parsed.dispose();
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
    },
  };
}
