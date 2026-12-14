import { describe, expect, it } from 'vitest';
import { activity, activityLabel, defaults, shouldAlert, terminalSignal } from './activity';
import { clipboardHistory as history } from './clipboard-history';
import { quotePaths } from './TerminalDrop';

describe('AI terminal notifications', () => {
  it('keeps elapsed time across approvals and suppresses repeated hook events', () => {
    const start = activity(undefined, 'codex', 'running', 1000)!;
    expect(activity(start, 'codex', 'running', 6000)).toBeNull();
    const waiting = activity(start, 'codex', 'waiting', 5000)!;
    expect(activity(waiting, 'codex', 'waiting', 20000)).toBeNull();
    const resume = activity(waiting, 'codex', 'running', 8000)!;
    const done = activity(resume, 'codex', 'done', 72000)!;
    expect(activityLabel(done)).toContain('1 分 11 秒');
    expect(activity(done, 'codex', 'done', 72300)).toBeNull();
    expect(activity(done, 'codex', 'running', 73000)?.start).toBe(73000);
  });
  it('distinguishes a background task from completion and respects filters', () => {
    const running = activity(undefined, 'agy', 'running', 1000)!;
    const background = activity(running, 'agy', 'background', 2000)!;
    expect(shouldAlert(background, defaults, 'key', false)).toBe(false);
    const done = activity(background, 'agy', 'done', 11000)!;
    expect(shouldAlert(done, defaults, 'key', true)).toBe(false);
    expect(shouldAlert(done, defaults, 'key', false)).toBe(true);
    expect(shouldAlert(done, { ...defaults, muted: ['key'] }, 'key', false)).toBe(false);
    expect(shouldAlert(done, { ...defaults, quiet: true }, 'key', false)).toBe(false);
    expect(shouldAlert(done, { ...defaults, seconds: 30 }, 'key', false)).toBe(false);
    expect(shouldAlert(done, { ...defaults, seconds: 10 }, 'key', false)).toBe(true);
    const failed = activity(running, 'agy', 'failed', 5000)!;
    expect(shouldAlert(failed, { ...defaults, seconds: 30 }, 'key', false)).toBe(true);
  });
  it('never infers completion from progress resets, bells or raw remote titles', () => {
    expect(terminalSignal(9, '4;0;0')).toBeUndefined();
    expect(terminalSignal(9, '4;4;30')).toBe('waiting');
    expect(terminalSignal(9, '4;2;30')).toBe('failed');
    expect(terminalSignal(777, 'notify;arbitrary;title')).toBe('attention');
    expect(terminalSignal(7, '')).toBe('attention');
  });
});

it('bounds clipboard memory, deduplicates and clears individual entries', () => {
  for (let i = 0; i < 33; i++) history.add('clip-' + i);
  history.add('clip-10');
  expect(history.list()).toHaveLength(30);
  expect(history.list()[0]).toBe('clip-10');
  expect(history.list()).not.toContain('clip-2');
  history.remove('clip-10');
  history.add('a'.repeat(131073));
  expect(history.list()).toHaveLength(29);
  history.clear();
  expect(history.list()).toHaveLength(0);
});

it('quotes dropped file paths without submitting input on either shell', () => {
  expect(quotePaths(["/home/a'b", '/dir/my 文.txt'], 'tmux')).toBe("'/home/a'\\''b' '/dir/my 文.txt' ");
  expect(quotePaths(["C:/a'b"], 'conpty')).toBe("'C:/a''b' ");
  expect(() => quotePaths(['bad\nname'], 'tmux')).toThrow();
  expect(() => quotePaths(['bad\x1bname'], 'local')).toThrow();
});
