import type { Terminal } from '@xterm/xterm';

// Interactive programs can repaint or switch buffers between press and
// release. Cache only the visible rows, indexed by terminal cells rather
// than UTF-16 offsets. This has no cost while the terminal is idle.
export function screenDrag(t: Terminal, down: MouseEvent, join: boolean) {
  const b = t.buffer.active;
  const { rows, cols } = t;
  const top = b.viewportY;
  const box = t.element!.querySelector('.xterm-screen')!.getBoundingClientRect();
  const cell = b.getNullCell();
  const lines = Array.from({ length: rows }, (_, i) => {
    const line = b.getLine(top + i);
    const text = line?.translateToString(true) ?? '';
    const offsets: number[] = [0];
    let offset = 0;
    for (let col = 0; col < cols; col++) {
      const c = line?.getCell(col, cell);
      if (c && c.getWidth() > 0) offset += c.getChars().length || 1;
      offsets.push(Math.min(text.length, offset));
    }
    return { text, offsets, wrap: line?.isWrapped };
  });
  function point(event: MouseEvent) {
    const y = Math.max(0, Math.min(rows - 1, Math.floor((event.clientY - box.top) * rows / box.height)));
    const x = Math.max(0, Math.min(cols, Math.round((event.clientX - box.left) * cols / box.width)));
    return { x, y };
  }
  const start = point(down);
  let moved = false;
  function extract(a: { x: number; y: number }, z: { x: number; y: number }, newline: string) {
    let text = '';
    for (let y = a.y; y <= z.y; y++) {
      const line = lines[y];
      if (y !== a.y && (!join || !line.wrap)) text += newline;
      text += line.text.slice(y === a.y ? line.offsets[a.x] : 0, y === z.y ? line.offsets[z.x] : undefined);
    }
    return text.replace(/\u00a0/g, ' ');
  }

  // Keep xterm's normal selection semantics, including dragging through
  // scrollback. Only substitute the old text for a drag within this frame.
  function originalSelection() {
    const pos = t.getSelectionPosition();
    if (!pos || t.cols !== cols || t.rows !== rows || t.buffer.active !== b || b.viewportY !== top ||
        pos.start.y < top || pos.end.y >= top + rows) return;
    return extract({ x: pos.start.x, y: pos.start.y - top }, { x: pos.end.x, y: pos.end.y - top },
      t.getSelection().includes('\r\n') ? '\r\n' : '\n');
  }
  function select(event: MouseEvent) {
    if (!moved && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 4) return;
    moved = true;
    const end = point(event);
    const [a, z] = end.y < start.y || (start.y === end.y && end.x < start.x) ? [end, start] : [start, end];
    const length = (z.y - a.y) * cols + z.x - a.x;
    if (t.cols === cols && t.rows === rows && b === t.buffer.active && top === b.viewportY) {
      if (length) t.select(a.x, top + a.y, length);
      else t.clearSelection();
    }
    return extract(a, z, '\n');
  }
  return { down, select, originalSelection };
}
