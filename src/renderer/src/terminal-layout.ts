import type { Terminal } from '@xterm/xterm';

// Use the last visible pane's character metrics for a new PTY until its
// own fit runs. xterm's private metrics may be absent on some renderers.
let lastCellSize = { width: 8.4, height: 18 };

export function rememberTerminalCellSize(terminal: Terminal) {
  type Metrics = { dimensions?: { css?: { cell?: typeof lastCellSize } } };
  const internal = terminal as unknown as { _core?: { _renderService?: Metrics } };
  const cell = internal._core?._renderService?.dimensions?.css?.cell;
  if (cell?.width && cell.height) lastCellSize = { width: cell.width, height: cell.height };
}

export function estimateTerminalGrid(stack: HTMLElement | null) {
  if (!stack?.clientWidth || !stack.clientHeight) return undefined;
  const pane = stack.querySelector<HTMLElement>('.terminal-pane.focused');
  const existing = stack.querySelector<HTMLElement>('.terminal-pane.focused .terminal-surface');
  const width = existing?.clientWidth || Math.max(160, (pane ?? stack).clientWidth - 56);
  const height = existing?.clientHeight || Math.max(80, (pane ?? stack).clientHeight - 66);
  return {
    cols: Math.max(20, Math.min(500, Math.floor(width / lastCellSize.width))),
    rows: Math.max(5, Math.min(500, Math.floor(height / lastCellSize.height))),
  };
}

// Keep remote PTY changes ordered and coalesce intermediate drag sizes.
export function bindTerminalLayout(
  measure: () => { cols: number; rows: number } | null,
  resize: (cols: number, rows: number) => Promise<void>,
  ready: () => Promise<void>,
  refresh: () => void,
  fail: (error: unknown) => void,
  initialSynced = '',
) {
  let disposed = false;
  let running = false;
  let pending: { cols: number; rows: number } | null = null;
  let synced = initialSynced;
  let started = false;
  const pump = async () => {
    if (running || disposed) return;
    running = true;
    try {
      while (pending && !disposed) {
        const size = pending;
        pending = null;
        const key = `${size.cols}:${size.rows}`;
        if (key !== synced) {
          await resize(size.cols, size.rows);
          if (disposed) return;
          synced = key;
        }
        if (!started) {
          await ready();
          if (disposed) return;
          started = true;
        }
      }
    } catch (error) {
      if (!disposed) fail(error);
    } finally { running = false; }
  };
  return {
    fit() {
      if (disposed) return;
      const size = measure();
      if (!size) return;
      refresh();
      pending = size;
      void pump();
    },
    dispose() { disposed = true; pending = null; },
  };
}
