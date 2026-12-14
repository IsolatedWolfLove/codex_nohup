import { describe, expect, it } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { bufferSnapshot, codeBlock, copyDefaults, lineSpan, needsConfirmation, oscLimit, parseCopyOptions, remoteCopyText, selectionText, singleLine, wordSpan } from './terminal-copy';

describe('terminal text and preferences', () => {
  it('loads validated preferences without treating arbitrary strings as switches', () => {
    expect(parseCopyOptions('broken')).toEqual(copyDefaults);
    expect(parseCopyOptions('{"autoCopy":false,"rightClick":"putty","feedback":"no","word":"bogus"}'))
      .toEqual({ ...copyDefaults, autoCopy: false, rightClick: 'putty' });
  });
  it('requires confirmation even for a single trailing return', () => {
    for (const value of ['a\r', 'a\n', 'a\r\nb', '一\n  二']) expect(needsConfirmation(value)).toBe(true);
    expect(needsConfirmation('a b')).toBe(false);
    expect(singleLine('  command\r\n  --option\n\targ')).toBe('  command --option arg');
  });
  it('keeps paths together and excludes Chinese punctuation for smart selection', () => {
    const text = '日志：/work/train-1.py，完成';
    const range = wordSpan(text, 5, 'smart');
    expect(text.slice(range.start, range.end)).toBe('/work/train-1.py');
    expect(wordSpan('🙂 文字', 1, 'smart')).toEqual({ start: 0, end: 2 });
    expect(lineSpan('one\ntwo\nthree', 6)).toEqual({ start: 4, end: 7 });
  });
  it('joins only soft wraps, leaving rectangular selections to xterm', () => {
    const lines = ['hello', 'world', '  code'];
    const t = {
      buffer: { active: { length: lines.length, getLine: (i: number) => ({
        isWrapped: i === 1, translateToString: (_trim: boolean, a?: number, b?: number) => lines[i].slice(a, b),
        getCell: () => ({ getWidth: () => 1 }),
      }) } },
      getSelection: () => 'lloworld\n  code',
      getSelectionPosition: () => ({ start: { x: 2, y: 0 }, end: { x: 6, y: 2 } }),
    } as unknown as Terminal;
    expect(selectionText(t, true, false)).toBe('lloworld\n  code');
    expect(selectionText(t, false, false)).toBe('llo\nworld\n  code');
    expect(selectionText(t, false, true)).toBe(t.getSelection());
    expect(bufferSnapshot(t, true, { row: 1, col: 2 })).toEqual({ text: 'helloworld\n  code', offset: 7 });
    expect(bufferSnapshot(t, false).text).toBe(lines.join('\n'));
  });
  it('copies the requested fenced block or the latest complete one, retaining indentation', () => {
    const text = '说明\n~~~python\nif a:\n    x()\n~~~\ntext\n~~~\nreply\n~~~\n~~~unclosed';
    expect(codeBlock(text, 14)).toBe('if a:\n    x()');
    expect(codeBlock(text)).toBe('reply');
    expect(codeBlock('nothing to copy')).toBe('');
    expect(codeBlock('1 │ if ok:\n2 │     work()', 3)).toBe('if ok:\n    work()');
    expect(codeBlock('│ \x60\x60\x60js\n│ const x = 3;\n│ \x60\x60\x60')).toBe('const x = 3;');
  });
});

describe('write-only OSC 52', () => {
  it('decodes Unicode and accepts the size boundary', () => {
    const text = '你好，world🙂\n';
    expect(remoteCopyText('c;' + Buffer.from(text).toString('base64'))).toBe(text);
    expect(remoteCopyText(';' + btoa('a'.repeat(oscLimit)))).toHaveLength(oscLimit);
    expect(remoteCopyText('c;' + btoa('a'.repeat(oscLimit + 1)))).toBeNull();
  });
  it.each(['c;?', ';?', 'c;', 'invalid', 'c;////', 'c;AA==', 'c;YQ===', 'c;YQ==;?', 'unknown;YQ=='])('rejects %s', data => {
    expect(remoteCopyText(data)).toBeNull();
  });
});
