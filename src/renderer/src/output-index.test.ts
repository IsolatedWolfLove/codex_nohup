import { describe, expect, it } from 'vitest';
import { afterRow, canRun, indexOutput } from './output-index';

describe('on-demand history index', () => {
  it('maps commands and colored markers to UTF-16 offsets in the original snapshot', () => {
    const text = '🟠 启动中\nops@gpu:~$ npm run build\n12:00:12 error: missing file\n$ npm test\n12 tests passed\n0 errors';
    const index = indexOutput(text);
    expect(index.marks).toEqual([{ row: 2, type: 'bad' }, { row: 4, type: 'good' }]);
    expect(index.commands).toEqual([{ row: 1, command: 'npm run build', end: 3 }, { row: 3, command: 'npm test', end: 6 }]);
    index.lines.forEach((line, i) => expect(text.slice(index.offsets[i], index.offsets[i] + line.length)).toBe(line));
  });
  it('recognizes common shells and leaves ordinary output as text', () => {
    const { commands } = indexOutput('regular > output\nPS C:\\work> git status\n[dev@box work]$ pwd\n❯ echo test\nserver says $ yes');
    expect(commands.map(c => c.command)).toEqual(['git status', 'pwd', 'echo test']);
  });
  it('caps the number of bars and keeps sparse errors in dense output', () => {
    const result = indexOutput('line\n'.repeat(9980) + 'error\nsuccess\n');
    expect(result.bins).toHaveLength(96);
    expect(result.bins.at(-1)).toMatchObject({ row: 9980, type: 'bad' });
    expect(indexOutput('').peak).toBe(1);
  });
  it('rejects line breaks, escape sequences and hidden direction changes before replay', () => {
    expect(canRun('echo 正常')).toBe(true);
    for (const value of ['', '   ', 'cd .\necho', 'ls\r', '\x1b[2J', '\u202elocal', 'a'.repeat(2049)]) expect(canRun(value)).toBe(false);
  });
  it('seeks strictly past a marker in the full list or one color', () => {
    const { marks, groups } = indexOutput('error\nnormal\ndone\nfailed');
    expect(afterRow([], 0)).toBe(0);
    expect(afterRow(marks, -1)).toBe(0);
    expect(afterRow(marks, 0)).toBe(1);
    expect(marks[afterRow(marks, 1)].row).toBe(2);
    expect(groups.bad[afterRow(groups.bad, 0)].row).toBe(3);
    expect(afterRow(marks, 3)).toBe(marks.length);
  });
});
