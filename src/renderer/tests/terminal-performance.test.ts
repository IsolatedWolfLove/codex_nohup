import { afterEach, describe, expect, it, vi } from 'vitest';
import { terminalInputWriter } from '../src/terminal-prediction';
import { bindTerminalOutput } from '../src/terminal-output';

const report = process.env.npm_lifecycle_event === 'test:performance:frontend';
const KiB = 1024;
const MiB = 1024 * KiB;

function percentile(values: number[], p: number) {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
}

afterEach(() => vi.useRealTimers());

describe('terminal input under a 300 ms remote echo delay', () => {
  it.each([1, 120])('preserves input with %i ms write acceptance', async acceptMs => {
    vi.useFakeTimers({ now: 0 });
    const spacingMs = 10;
    const echoMs = 300;
    const cycle = [...'echo 多语言🙂'.repeat(6), '\x7f', '\t', '\x1b[D', '\r'];
    const keys = Array.from({ length: 8 }, () => cycle).flat();
    const writes: string[] = [];
    const echoes: string[] = [];
    const waits: number[] = [];
    let inFlight = 0, maxInFlight = 0, peakQueue = 0, writesBeforeEcho = 0;
    const errors: unknown[] = [];
    const writer = terminalInputWriter(async data => {
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      if (!echoes.length) writesBeforeEcho++;
      writes.push(data);
      let batch = '';
      while (batch.length < data.length && waits.length < keys.length) {
        waits.push(Date.now() - waits.length * spacingMs);
        batch += keys[waits.length - 1];
      }
      if (batch !== data || (/[\x00-\x1f\x7f]/.test(data) && !cycle.includes(data))) {
        throw new Error('split a key, reordered input or merged a control sequence');
      }
      await new Promise<void>(done => setTimeout(done, acceptMs));
      inFlight--;
      // An echo arriving over SSH cannot hold up the next accepted write.
      setTimeout(() => echoes.push(data), echoMs);
    }, error => errors.push(error));
    for (const [i, key] of keys.entries()) {
      writer.write(key);
      peakQueue = Math.max(peakQueue, i + 1 - waits.length);
      await vi.advanceTimersByTimeAsync(spacingMs);
    }
    await vi.runAllTimersAsync();
    writer.dispose();
    expect(errors).toEqual([]);
    expect(writes[0]).toBe(keys[0]);
    expect(writes.join('')).toBe(keys.join(''));
    expect(echoes).toEqual(writes);
    expect(writesBeforeEcho).toBeGreaterThan(1);
    expect(maxInFlight).toBe(1);
    expect(waits[0]).toBe(0);
    if (acceptMs < spacingMs) expect(peakQueue).toBe(0);
    else {
      expect(peakQueue).toBeGreaterThan(0);
      expect(writes.length).toBeLessThan(keys.length);
    }
    if (report) console.log({ acceptMs, echoMs, keys: keys.length, writes: writes.length, writesBeforeEcho, peakQueue,
      waitP50ms: percentile(waits, .5), waitP95ms: percentile(waits, .95), waitMaxMs: Math.max(...waits) });
  });
});

const windowBytes = 256 * KiB;
const replayBytes = 2 * MiB;

function outputTab(index: number) {
  const id = String(index);
  const expected = Buffer.alloc(windowBytes, '\x1b[32m任务完成\x1b[0m\r\n');
  for (let i = 0; i < windowBytes; i += 32 * KiB) {
    expected.writeUInt32LE(index, i);
    expected.writeUInt32LE(i, i + 4);
  }
  // Encode outside the measured loop, exactly as the backend would.
  const packets = (size: number) => Array.from({ length: windowBytes / size }, (_, i) => ({
    data: expected.subarray(i * size, (i + 1) * size).toString('base64'),
    end: (i + 1) * size,
  })).reverse();
  const replay = packets(128 * KiB);
  const live = packets(32 * KiB);
  const parsed: Array<() => void> = [];
  let delivered = 0, acknowledged = 0, acks = 0;
  const output = bindTerminalOutput(id, (bytes, event, complete) => {
    const start = delivered % windowBytes;
    if (event.through !== delivered + bytes.length || event.replay !== (delivered < replayBytes) ||
        !expected.subarray(start, start + bytes.length).equals(bytes)) {
      throw new Error('out-of-order data or cross-tab delivery');
    }
    delivered += bytes.length;
    parsed.push(complete);
  }, async through => {
    acknowledged = through;
    acks++;
  }, error => { throw error; });
  return {
    receive(base: number) {
      for (const { end, data } of base < replayBytes ? replay : live) {
        output.receive({ terminalId: id, view: id, through: base + end, data, type: 'data',
          replay: base < replayBytes, moreReplay: base + end < replayBytes });
      }
      if (acknowledged !== base) throw new Error('released credit before parsing');
    },
    parse() {
      for (const complete of parsed) complete();
      parsed.length = 0;
      if (acknowledged !== delivered) throw new Error('missing credit after parsing');
    },
    finish(total: number) {
      output.dispose();
      expect(output.stats).toMatchObject({ bytes: total, pending: 0, peak: windowBytes });
      expect(acknowledged).toBe(total);
      return acks;
    },
  };
}

describe('terminal output under sustained load', () => {
  it.each([1, 20])('decodes and acknowledges replay and live traffic for %i tab(s)', count => {
    const total = replayBytes + (count === 1 ? 16 : 1) * MiB;
    const tabs = Array.from({ length: count }, (_, i) => outputTab(i));
    const start = performance.now();
    for (let base = 0; base < total; base += windowBytes) {
      // Fill every window before simulating any xterm parse callbacks.
      for (const tab of tabs) tab.receive(base);
      for (const tab of tabs) tab.parse();
    }
    const elapsedMs = performance.now() - start;
    const acks = tabs.reduce((sum, tab) => sum + tab.finish(total), 0);
    const totalMiB = total * count / MiB;
    if (report) console.log({ tabs: count, totalMiB, acks, peakPerTabKiB: windowBytes / KiB,
      elapsedMs: elapsedMs.toFixed(1), MiBPerSec: (totalMiB * 1000 / elapsedMs).toFixed(1) });
  });
});
