import { Terminal } from '@xterm/xterm';

const totalBytes = 1024 * 1024;
const chunkBytes = 32 * 1024;
const lineBytes = 64;
const finalText = 'DONE 输出完成';

function outputStream() {
  const encoder = new TextEncoder();
  const line = encoder.encode('\x1b[36mINFO\x1b[0m 正在编译模块 build=1024 progress=75%');
  const data = new Uint8Array(totalBytes).fill(0x20);
  for (let offset = 0; offset < totalBytes - lineBytes; offset += lineBytes) {
    data.set(line, offset);
    data[offset + lineBytes - 2] = 13;
    data[offset + lineBytes - 1] = 10;
  }
  data.set(encoder.encode('\x1b[32m' + finalText + '\x1b[0m'), totalBytes - lineBytes);
  return data;
}

// Measure xterm's asynchronous parsing with the default DOM renderer attached.
// Exclude fixture construction, SSH, bridge transport and the final screen paint.
export async function runTerminalThroughput() {
  const data = outputStream();
  const surface = document.createElement('div');
  surface.className = 'terminal-surface';
  const terminal = new Terminal({ cols: 100, rows: 24, cursorBlink: false });
  document.body.append(surface);
  try {
    terminal.open(surface);
    let lineFeeds = 0;
    terminal.onLineFeed(() => { lineFeeds++; });
    let parsedBytes = 0;
    const start = performance.now();
    await new Promise<void>(resolve => {
      for (let offset = 0; offset < data.byteLength; offset += chunkBytes) {
        const chunk = data.subarray(offset, offset + chunkBytes);
        terminal.write(chunk, () => {
          parsedBytes += chunk.byteLength;
          if (offset + chunk.byteLength === data.byteLength) resolve();
        });
      }
    });
    const elapsedMs = performance.now() - start;
    const buffer = terminal.buffer.active;
    const last = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true).trimEnd();
    if (parsedBytes !== totalBytes || lineFeeds !== totalBytes / lineBytes - 1 || last !== finalText) {
      throw Error(`Incomplete terminal output (${parsedBytes} bytes, ${lineFeeds} line feeds, last line ${JSON.stringify(last)})`);
    }
    return {
      parsedBytes, chunkBytes, lineFeeds,
      elapsedMs: Number(elapsedMs.toFixed(2)),
      mibPerSecond: Number((parsedBytes * 1000 / (1024 * 1024 * elapsedMs)).toFixed(2)),
    };
  } finally {
    terminal.dispose();
    surface.remove();
  }
}
