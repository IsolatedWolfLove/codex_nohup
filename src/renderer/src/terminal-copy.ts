import type { Terminal } from '@xterm/xterm';

export interface CopyOptions {
  history: boolean;
  autoCopy: boolean;
  dragInApps: boolean;
  smartCtrlC: boolean;
  feedback: boolean;
  clearAfterCopy: boolean;
  rightClick: 'smart' | 'menu' | 'putty';
  word: 'smart' | 'space' | 'default';
  joinWrapped: boolean;
  confirmPaste: boolean;
}
export const copyDefaults: CopyOptions = {
  history: true,
  autoCopy: false, dragInApps: true, smartCtrlC: true, feedback: true, clearAfterCopy: false,
  rightClick: 'smart', word: 'smart', joinWrapped: true, confirmPaste: true,
};
export function parseCopyOptions(raw: string | null): CopyOptions {
  const result = { ...copyDefaults };
  try {
    const value = JSON.parse(raw || 'null');
    if (value) {
      for (const key of ['history', 'autoCopy', 'dragInApps', 'smartCtrlC', 'feedback', 'clearAfterCopy', 'joinWrapped', 'confirmPaste'] as const) {
        if (typeof value[key] === 'boolean') result[key] = value[key];
      }
      if (['smart', 'menu', 'putty'].includes(value.rightClick)) result.rightClick = value.rightClick;
      if (['smart', 'space', 'default'].includes(value.word)) result.word = value.word;
    }
  } catch { /* Ignore corrupt preferences. */ }
  return result;
}

export type Span = { start: number; end: number };
export function singleLine(value: string) {
  const lines = value.split(/\r\n?|\n/);
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) lines[i] = lines[i].trimStart();
    if (i < lines.length - 1) lines[i] = lines[i].trimEnd();
  }
  return lines.join(' ');
}
export function textStats(value: string) {
  let chars = 0, lines = value ? 1 : 0;
  for (const char of value) {
    chars++;
    if (char === '\n') lines++;
  }
  return { chars, lines };
}
export const needsConfirmation = (value: string) => /[\r\n]/.test(value);
export function wordSeparator(mode: CopyOptions['word']) {
  const normal = ' ()[]{}\',"\x60';
  if (mode === 'space') return ' \t';
  return mode === 'smart' ? normal + '，。！？、；：（）【】《》「」“”‘’<>|│┃;' : normal;
}

// Offsets in a DOM text node are UTF-16 offsets, not terminal columns.
export function wordSpan(text: string, offset: number, mode: CopyOptions['word']): Span {
  if (!text) return { start: 0, end: 0 };
  let start = Math.max(0, Math.min(offset, text.length - 1));
  if (/[\uDC00-\uDFFF]/.test(text[start])) start--;
  let end = start + (text.codePointAt(start)! > 0xffff ? 2 : 1);
  const separators = wordSeparator(mode);
  const isWord = (c: string) => !/\s/.test(c) && !separators.includes(c);
  if (isWord(text[start])) {
    while (start && isWord(text[start - 1])) start--;
    while (end < text.length && isWord(text[end])) end++;
  }
  return { start, end };
}

export function bufferPoint(t: Terminal, x: number, y: number) {
  const bounds = t.element!.querySelector('.xterm-screen')!.getBoundingClientRect();
  const col = Math.min(t.cols - 1, Math.max(0, Math.floor((x - bounds.left) * t.cols / bounds.width)));
  const row = Math.min(t.rows - 1, Math.max(0, Math.floor((y - bounds.top) * t.rows / bounds.height)));
  return { col, row: row + t.buffer.active.viewportY };
}

export function bufferSnapshot(t: Terminal, join: boolean, point?: { col: number; row: number }) {
  const b = t.buffer.active;
  const lines: string[] = [];
  let length = 0, offset = 0;
  for (let i = 0; i < b.length; i++) {
    const line = b.getLine(i);
    if (!line) continue;
    if (i && (!join || !line.isWrapped)) { lines.push('\n'); length++; }
    const text = line.translateToString(true);
    if (point?.row === i) {
      const col = line.getCell(point.col)?.getWidth() === 0 ? Math.max(0, point.col - 1) : point.col;
      offset = length + Math.min(text.length, line.translateToString(false, 0, col).length);
    }
    lines.push(text);
    length += text.length;
  }
  const text = lines.join('').replace(/\n+$/, '').replace(/\u00a0/g, ' ');
  return { text, offset: Math.min(text.length, offset) };
}

export function selectionText(t: Terminal, join: boolean, column: boolean) {
  const pos = t.getSelectionPosition();
  if (!pos || join || column || pos.start.y === pos.end.y) return t.getSelection();
  const lines: string[] = [];
  for (let row = pos.start.y; row <= pos.end.y; row++) {
    lines.push(t.buffer.active.getLine(row)?.translateToString(true, row === pos.start.y ? pos.start.x : 0,
      row === pos.end.y ? pos.end.x : undefined) ?? '');
  }
  return lines.join(/\r\n/.test(t.getSelection()) ? '\r\n' : '\n').replace(/\u00a0/g, ' ');
}

export function lineSpan(text: string, offset: number): Span {
  const end = text.indexOf('\n', offset);
  return { start: offset ? text.lastIndexOf('\n', offset - 1) + 1 : 0, end: end < 0 ? text.length : end };
}

// Only strip fences and visual gutters for the explicit code action.
// Prefer the block containing the pointer, otherwise use the latest complete block.
export function codeBlock(text: string, offset?: number): string {
  const lines = text.split('\n');
  const row = offset === undefined ? -1 : text.slice(0, offset).split('\n').length - 1;
  const clean = (value: string[]) => {
    let result = value;
    if (result.every(s => !s.trim() || /^\s*[│┃]/.test(s))) result = result.map(s => s.replace(/^\s*[│┃] ?/, '').replace(/ *[│┃]\s*$/, ''));
    if (result.every(s => !s.trim() || /^\s*\d+\s*[│┃|]/.test(s))) result = result.map(s => s.replace(/^\s*\d+\s*[│┃|] ?/, ''));
    return result.join('\n');
  };
  let start = -1, fence = '', latest = '';
  for (let i = 0; i < lines.length; i++) {
    const marker = lines[i].match(/^\s*(?:[│┃]\s*)?(\x60{3,}|~{3,})(.*)$/);
    if (!marker) continue;
    if (start === -1) { start = i; fence = marker[1]; continue; }
    if (!marker[1].startsWith(fence) || marker[2].replace(/[│┃]/g, '').trim()) continue;
    latest = clean(lines.slice(start + 1, i));
    if (row >= start && row <= i) return latest;
    start = -1;
  }
  if (row >= 0 && lines[row]?.trim()) {
    const codeLine = (s: string) => /^(?:\s*(?:\d+\s*)?[│┃]|[ \t]{2,}\S|\t\S|\s*\d+\s*\|)/.test(s);
    if (codeLine(lines[row])) {
      let a = row, b = row;
      while (a && codeLine(lines[a - 1])) a--;
      while (b + 1 < lines.length && codeLine(lines[b + 1])) b++;
      return clean(lines.slice(a, b + 1));
    }
  }
  return latest;
}

export const oscLimit = 128 * 1024;
// OSC 52 is write-only. Never answer a query or interpret a malformed payload as "clear".
export function remoteCopyText(data: string): string | null {
  if (data.length > Math.ceil(oscLimit / 3) * 4 + 3) return null;
  const split = data.indexOf(';');
  if (split < 0 || !['', 'c', 'p', 's', 'cp', 'pc'].includes(data.slice(0, split))) return null;
  const encoded = data.slice(split + 1);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  try {
    const binary = atob(encoded);
    if (!binary || binary.length > oscLimit || binary.includes('\0')) return null;
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, c => c.charCodeAt(0))) || null;
  } catch { return null; }
}
