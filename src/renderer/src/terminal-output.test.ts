import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindTerminalOutput } from './terminal-output';

const packet = (data: string, through: number, view = 'a') => ({
  type: 'data' as const, terminalId: 't', view, through, data: btoa(data),
});

afterEach(() => vi.useRealTimers());

describe('terminal output credit', () => {
  it('reorders byte ranges, ignores stale views and returns credit after parsing', () => {
    vi.useFakeTimers();
    const ack = vi.fn(async () => {});
    const callbacks: (() => void)[] = [];
    let text = '';
    const output = bindTerminalOutput('a', (data, _, complete) => {
      text += new TextDecoder().decode(data);
      callbacks.push(complete);
    }, ack, vi.fn());
    output.receive(packet('bad', 3, 'old'));
    output.receive(packet('def', 6));
    output.receive(packet('def', 6));
    expect(text).toBe('');
    output.receive(packet('abc', 3));
    output.receive(packet('abc', 3));
    expect(text).toBe('abcdef');
    expect(output.stats).toMatchObject({ batches: 2, pending: 6, peak: 6 });
    vi.advanceTimersByTime(500);
    expect(ack).not.toHaveBeenCalled();
    callbacks.forEach(callback => callback());
    vi.advanceTimersByTime(81);
    expect(ack).toHaveBeenCalledExactlyOnceWith(6);
    expect(output.stats.pending).toBe(0);
    output.dispose();
  });

  it('acknowledges sustained output without a timer and ignores late callbacks', () => {
    const ack = vi.fn(async () => {});
    let parsed = () => {};
    const output = bindTerminalOutput('a', (_, __, complete) => { parsed = complete; }, ack, vi.fn());
    output.receive(packet('x'.repeat(65536), 65536));
    expect(ack).not.toHaveBeenCalled();
    parsed();
    expect(ack).toHaveBeenCalledExactlyOnceWith(65536);
    output.receive(packet('x'.repeat(65536), 131072));
    output.dispose();
    parsed();
    expect(ack).toHaveBeenCalledTimes(1);
  });
});

it('fails once on a missing byte range even with only a few queued bytes', () => {
  vi.useFakeTimers();
  const fail = vi.fn(), write = vi.fn();
  const output = bindTerminalOutput('a', write, async () => {}, fail);
  output.receive(packet('b', 2));
  vi.advanceTimersByTime(3500);
  expect(fail).not.toHaveBeenCalled();
  output.receive(packet('c', 3));
  vi.advanceTimersByTime(501);
  output.receive(packet('a', 1));
  vi.advanceTimersByTime(5000);
  expect(fail).toHaveBeenCalledTimes(1);
  expect(write).not.toHaveBeenCalled();
});

it('clears the gap timer on recovery and disposal, allowing a separate gap its own deadline', () => {
  vi.useFakeTimers();
  const fail = vi.fn();
  const output = bindTerminalOutput('a', (_data, _packet, done) => done(), async () => {}, fail);
  output.receive(packet('b', 2));
  output.receive(packet('d', 4));
  vi.advanceTimersByTime(3500);
  output.receive(packet('a', 1));
  vi.advanceTimersByTime(3500);
  output.receive(packet('c', 3));
  vi.advanceTimersByTime(5000);
  expect(output.stats.pending).toBe(0);
  output.receive(packet('z', 26));
  output.dispose();
  vi.advanceTimersByTime(5000);
  expect(fail).not.toHaveBeenCalled();
});
