import type { TerminalEvent } from '../../shared/contracts';
import { decodeTerminalData } from './desktop-api';

type Packet = Extract<TerminalEvent, { type: 'data' }>;
type Write = (data: Uint8Array, packet: Packet, parsed: () => void) => void;
const ackStep = 64 * 1024;

// Inline and resource-backed events can arrive through different WebView
// paths. Commit by byte offset and return credit only after xterm has parsed
// the data. Neither console output nor clipboard contents enter the metrics.
export function bindTerminalOutput(view: string, write: Write, acknowledge: (through: number) => Promise<void>, fail: (error: unknown) => void) {
  const waiting = new Map<number, { packet: Packet; data: Uint8Array }>();
  const stats = { bytes: 0, batches: 0, small: 0, large: 0, pending: 0, peak: 0 };
  let next = 0;
  let parsed = 0;
  let sent = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gapTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  function dispose() {
    disposed = true;
    waiting.clear();
    clearTimeout(timer);
    clearTimeout(gapTimer);
  }
  function lostPacket() {
    if (disposed) return;
    dispose();
    fail(new Error('终端输出缺失，无法继续按顺序显示'));
  }
  const ack = () => {
    clearTimeout(timer);
    timer = undefined;
    if (disposed || parsed <= sent) return;
    const through = parsed;
    sent = through;
    void acknowledge(through).catch(error => {
      if (!disposed && sent === through) {
        sent = 0;
        fail(error);
      }
    });
  };
  const ingest = (data: Uint8Array, packet: Packet) => {
    stats.bytes += data.length;
    stats.batches++;
    if (data.length <= 5 * 1024) stats.small++;
    if (data.length >= 64 * 1024) stats.large++;
    write(data, packet, () => {
      if (disposed) return;
      stats.pending -= data.length;
      if (!packet.through) return;
      parsed = packet.through;
      if (parsed - sent >= ackStep) ack();
      else timer ??= setTimeout(ack, 80);
    });
  };
  return {
    stats,
    receive(packet: Packet) {
      if (disposed || (packet.view && packet.view !== view)) return;
      const data = decodeTerminalData(packet.data);
      const start = (packet.through ?? data.length) - data.length;
      if (packet.through && (start < next || waiting.has(start))) return;
      stats.pending += data.length;
      stats.peak = Math.max(stats.peak, stats.pending);
      if (!packet.through) { ingest(data, packet); return; }
      if (start !== next) {
        // A permanently missing event must not create an unbounded queue.
        if (stats.pending > 512 * 1024) { lostPacket(); return; }
        waiting.set(start, { packet, data });
        // More out-of-order traffic must not extend this gap's deadline.
        gapTimer ??= setTimeout(lostPacket, 4000);
        return;
      }
      next = packet.through;
      ingest(data, packet);
      let item = waiting.get(next);
      while (item) {
        waiting.delete(next);
        next += item.data.length;
        ingest(item.data, item.packet);
        item = waiting.get(next);
      }
      if (gapTimer !== undefined) {
        clearTimeout(gapTimer);
        gapTimer = waiting.size ? setTimeout(lostPacket, 4000) : undefined;
      }
    },
    dispose,
  };
}
