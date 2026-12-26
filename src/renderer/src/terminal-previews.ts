import type { Terminal } from '@xterm/xterm';

// Reuse xterm's buffer. No output listener, offscreen renderer or screenshot cache.
const mounted = new Map<string, Terminal>();
export function registerPreview(id: string, terminal: Terminal) {
  mounted.set(id, terminal);
  return () => { if (mounted.get(id) === terminal) mounted.delete(id); };
}

export function previewLines(id: string) {
  const t = mounted.get(id);
  if (!t) return '';
  const b = t.buffer.active;
  const lines: string[] = [];
  const last = Math.min(b.length - 1, b.baseY + t.rows - 1);
  for (let row = last; row >= Math.max(0, last - 63) && lines.length < 6; row--) {
    const text = b.getLine(row)?.translateToString(true, 0, 160);
    if (text?.trim()) lines.push(text);
  }
  return lines.reverse().join('\n');
}
