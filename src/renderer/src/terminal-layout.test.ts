import { describe, expect, it, vi } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { bindTerminalLayout, estimateTerminalGrid, rememberTerminalCellSize } from './terminal-layout';

function fixture() {
  let size: { cols: number; rows: number } | null = { cols: 100, rows: 30 };
  const resize = vi.fn<(cols: number, rows: number) => Promise<void>>().mockResolvedValue();
  const ready = vi.fn<() => Promise<void>>().mockResolvedValue();
  const refresh = vi.fn();
  const fail = vi.fn();
  const layout = bindTerminalLayout(() => size, resize, ready, refresh, fail);
  return { layout, resize, ready, refresh, fail, size: (next: typeof size) => { size = next; } };
}

describe('terminal layout synchronization', () => {
  it('waits for a visible size and remote resize before releasing output', async () => {
    const f = fixture();
    f.size(null); f.layout.fit();
    expect(f.ready).not.toHaveBeenCalled();
    let finish!: () => void;
    f.resize.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    f.size({ cols: 100, rows: 30 }); f.layout.fit();
    expect(f.ready).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(f.ready).toHaveBeenCalledTimes(1));
    f.layout.fit();
    await Promise.resolve();
    expect(f.resize).toHaveBeenCalledTimes(1);
    expect(f.refresh).toHaveBeenCalledTimes(2);
    f.layout.dispose();
  });

  it('serializes resizes and keeps the latest size during a drag', async () => {
    const f = fixture();
    let finish!: () => void;
    f.resize.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    f.layout.fit();
    f.size({ cols: 110, rows: 31 }); f.layout.fit();
    f.size({ cols: 120, rows: 32 }); f.layout.fit();
    expect(f.resize).toHaveBeenCalledTimes(1);
    finish();
    await vi.waitFor(() => expect(f.resize).toHaveBeenCalledTimes(2));
    expect(f.resize).toHaveBeenLastCalledWith(120, 32);
    expect(f.ready).toHaveBeenCalledTimes(1);
    f.layout.dispose();
  });

  it('does not start a disposed terminal after a pending resize', async () => {
    const f = fixture();
    let finish!: () => void;
    f.resize.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    f.layout.fit(); f.layout.dispose(); finish();
    await Promise.resolve(); await Promise.resolve();
    expect(f.ready).not.toHaveBeenCalled();
  });

  it('reports failed resizes and retries on the next layout update', async () => {
    const f = fixture();
    f.resize.mockRejectedValueOnce(new Error('offline'));
    f.layout.fit();
    await vi.waitFor(() => expect(f.fail).toHaveBeenCalledTimes(1));
    expect(f.ready).not.toHaveBeenCalled();
    f.layout.fit();
    await vi.waitFor(() => expect(f.ready).toHaveBeenCalledTimes(1));
    f.layout.dispose();
  });

  it('skips initial resize when size already matches openSession dimensions', async () => {
    let size: { cols: number; rows: number } | null = { cols: 100, rows: 30 };
    const resize = vi.fn<(cols: number, rows: number) => Promise<void>>().mockResolvedValue();
    const ready = vi.fn<() => Promise<void>>().mockResolvedValue();
    const refresh = vi.fn();
    const fail = vi.fn();
    const layout = bindTerminalLayout(() => size, resize, ready, refresh, fail, '100:30');
    layout.fit();
    await vi.waitFor(() => expect(ready).toHaveBeenCalledTimes(1));
    expect(resize).not.toHaveBeenCalled();
    size = { cols: 120, rows: 40 };
    layout.fit();
    await vi.waitFor(() => expect(resize).toHaveBeenCalledWith(120, 40));
    layout.dispose();
  });
});

describe('initial terminal dimensions', () => {
  it('waits for visibility and uses the workspace bounds before the first fit', () => {
    const stack = { clientWidth: 896, clientHeight: 606, querySelector: () => null } as unknown as HTMLElement;
    expect(estimateTerminalGrid(null)).toBeUndefined();
    expect(estimateTerminalGrid({ clientWidth: 0 } as HTMLElement)).toBeUndefined();
    expect(estimateTerminalGrid(stack)).toEqual({ cols: 100, rows: 30 });
  });

  it('reuses measured cell dimensions, clamps the grid and tolerates missing metrics', () => {
    const cell = { width: 10, height: 20 };
    const terminal = { _core: { _renderService: { dimensions: { css: { cell } } } } } as unknown as Terminal;
    const surface = { clientWidth: 720, clientHeight: 480 };
    const stack = { clientWidth: 900, clientHeight: 640, querySelector: () => surface } as unknown as HTMLElement;
    try {
      rememberTerminalCellSize(terminal);
      rememberTerminalCellSize({} as Terminal);
      expect(estimateTerminalGrid(stack)).toEqual({ cols: 72, rows: 24 });
      surface.clientWidth = 1;
      surface.clientHeight = 20000;
      expect(estimateTerminalGrid(stack)).toEqual({ cols: 20, rows: 500 });
    } finally {
      Object.assign(cell, { width: 8.4, height: 18 });
      rememberTerminalCellSize(terminal);
    }
  });
});
