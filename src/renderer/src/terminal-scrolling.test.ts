import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { bindTerminalScrolling } from './terminal-scrolling';

afterEach(() => { vi.unstubAllGlobals(); });

function fixture(type = 'normal', backend = 'conpty') {
  vi.stubGlobal('window', globalThis);
  let parsed = () => {};
  const surface = Object.assign(new EventTarget(), { clientHeight: 240, querySelector: () => ({ getBoundingClientRect: () => ({ height: 240 }) }) });
  const instance = { modes: { mouseTrackingMode: 'none' }, rows: 24, buffer: { active: { type, baseY: 100, viewportY: 100 } },
    scrollLines: vi.fn(), scrollToLine: vi.fn(), onScroll: () => ({ dispose() {} }),
    onWriteParsed: (fn: () => void) => { parsed = fn; return { dispose() {} }; }, onResize: () => ({ dispose() {} }) };
  const api = {
    getTerminalScrollState: vi.fn().mockResolvedValue({ lines: 100, position: 100, rows: 24 }),
    scrollTerminal: vi.fn().mockResolvedValue({ lines: 100, position: 90, rows: 24 }),
  };
  const fail = vi.fn();
  const update = vi.fn();
  const scroller = bindTerminalScrolling(instance as unknown as Terminal, surface as unknown as HTMLElement, backend, 'id', api, update, fail, () => true);
  const wheel = (deltaY: number, deltaMode = 0) => {
    const event = Object.assign(new Event('wheel', { cancelable: true }), { deltaY, deltaMode });
    surface.dispatchEvent(event); return event;
  };
  const touch = (type: string, y: number) => {
    const event = Object.assign(new Event(type, { cancelable: true }), { touches: [{ clientY: y }] });
    surface.dispatchEvent(event); return event;
  };
  return { scroller, instance, api, wheel, touch, fail, update, parsed };
}

describe('terminal scrolling', () => {
  it.each(['vt200', 'drag', 'any'])('passes %s application wheels through without showing shell history', async (mode) => {
    for (const backend of ['tmux', 'conpty']) {
      const f = fixture('alternate', backend);
      try {
        await Promise.resolve();
        f.instance.modes.mouseTrackingMode = mode;
        expect(f.wheel(-3, 1).defaultPrevented).toBe(false);
        expect(f.wheel(3, 1).defaultPrevented).toBe(false);
        expect(f.api.scrollTerminal).not.toHaveBeenCalled();
        expect(f.instance.scrollLines).not.toHaveBeenCalled();
        // Exiting the application restores normal history scrolling.
        f.instance.modes.mouseTrackingMode = 'none';
        expect(f.wheel(-3, 1).defaultPrevented).toBe(true);
        if (backend === 'tmux') {
          await vi.waitFor(() => expect(f.api.scrollTerminal).toHaveBeenCalledWith('id', -3, true));
        } else expect(f.instance.scrollLines).toHaveBeenCalledWith(-3);
      } finally { f.scroller.dispose(); }
    }
  });
  it('drops queued history wheels when an application enables mouse reporting', async () => {
    const f = fixture('alternate', 'tmux');
    try {
      // Initial remote state polling holds the history request in the queue.
      f.wheel(-3, 1);
      f.instance.modes.mouseTrackingMode = 'drag';
      await Promise.resolve();
      await Promise.resolve();
      expect(f.api.scrollTerminal).not.toHaveBeenCalled();
    } finally { f.scroller.dispose(); }
  });

  it('loads history on the first tmux escape sequence without polling on every write', async () => {
    const f = fixture('normal', 'tmux');
    try {
      expect(f.api.getTerminalScrollState).not.toHaveBeenCalled();
      f.instance.buffer.active.type = 'alternate';
      f.parsed();
      await Promise.resolve();
      for (let i = 0; i < 30; i++) f.parsed();
      expect(f.api.getTerminalScrollState).toHaveBeenCalledExactlyOnceWith('id');
    } finally { f.scroller.dispose(); }
  });
  it('keeps an absolute drag while the initial history size is still unknown', async () => {
    const f = fixture('normal', 'tmux');
    try {
      f.instance.buffer.active.type = 'alternate';
      f.scroller.setPosition(72);
      await vi.waitFor(() => expect(f.api.scrollTerminal).toHaveBeenCalledWith('id', 72, false));
    } finally { f.scroller.dispose(); }
  });
  it('keeps the first history size when automatic terminal input invalidates a pending poll', async () => {
    const f = fixture('normal', 'tmux');
    try {
      f.api.getTerminalScrollState.mockResolvedValueOnce({ lines: 1971, position: 200, rows: 24 });
      f.instance.buffer.active.type = 'alternate';
      f.parsed();
      f.scroller.input();
      await Promise.resolve();
      expect(f.update).toHaveBeenLastCalledWith({ lines: 1971, position: 1971, rows: 24 });
    } finally { f.scroller.dispose(); }
  });
  it('routes touch drags to remote tmux history and removes handlers on dispose', async () => {
    const f = fixture('alternate', 'tmux');
    try {
      await Promise.resolve();
      f.touch('touchstart', 100);
      expect(f.touch('touchmove', 130).defaultPrevented).toBe(true);
      await vi.waitFor(() => expect(f.api.scrollTerminal).toHaveBeenCalledWith('id', -3, true));
      expect(f.instance.scrollLines).not.toHaveBeenCalled();
      f.scroller.dispose();
      expect(f.touch('touchmove', 150).defaultPrevented).toBe(false);
    } finally { f.scroller.dispose(); }
  });
  it('skips unchanged scrollbar updates during output', () => {
    const f = fixture();
    try {
      f.scroller.setPosition(100);
      expect(f.update).toHaveBeenCalledTimes(1);
      f.instance.buffer.active.viewportY = 93;
      f.scroller.setPosition(93);
      expect(f.update).toHaveBeenCalledTimes(2);
    } finally { f.scroller.dispose(); }
  });

  it('scrolls local history and accumulates touchpad fractions', () => {
    const f = fixture();
    try {
      expect(f.wheel(-4).defaultPrevented).toBe(true);
      f.wheel(-4); f.wheel(-4);
      expect(f.instance.scrollLines).toHaveBeenCalledExactlyOnceWith(-1);
      f.scroller.setPosition(30);
      expect(f.instance.scrollToLine).toHaveBeenCalledWith(30);
      expect(f.api.scrollTerminal).not.toHaveBeenCalled();
    } finally { f.scroller.dispose(); }
  });
  it('routes tmux alternate-screen wheels and scrollbar positions to history', async () => {
    const f = fixture('alternate', 'tmux');
    try {
      await Promise.resolve();
      f.wheel(-3, 1);
      await vi.waitFor(() => expect(f.api.scrollTerminal).toHaveBeenCalledWith('id', -3, true));
      f.scroller.setPosition(15);
      await vi.waitFor(() => expect(f.api.scrollTerminal).toHaveBeenCalledWith('id', 15, false));
      expect(f.instance.scrollLines).not.toHaveBeenCalled();
    } finally { f.scroller.dispose(); }
  });
  it('coalesces wheel requests while an earlier scroll is pending', async () => {
    const f = fixture('alternate', 'tmux');
    try {
      await Promise.resolve();
      let resolve!: (state: {lines:number; position:number; rows:number}) => void;
      f.api.scrollTerminal.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
      f.wheel(-1, 1); f.wheel(-2, 1); f.wheel(-3, 1);
      expect(f.api.scrollTerminal).toHaveBeenCalledTimes(1);
      resolve({lines:100,position:99,rows:24});
      await vi.waitFor(() => expect(f.api.scrollTerminal).toHaveBeenLastCalledWith('id', -5, true));
    } finally { f.scroller.dispose(); }
  });
  it('optimistically updates remote scrollbar position before RPC resolves', async () => {
    vi.stubGlobal('window', globalThis);
    const surface = Object.assign(new EventTarget(), { clientHeight: 240, querySelector: () => ({ getBoundingClientRect: () => ({ height: 240 }) }) });
    const instance = { modes: { mouseTrackingMode: 'none' }, rows: 24, buffer: { active: { type: 'alternate', baseY: 100, viewportY: 100 } },
      scrollLines: vi.fn(), scrollToLine: vi.fn(), onScroll: () => ({ dispose() {} }),
      onWriteParsed: () => ({ dispose() {} }), onResize: () => ({ dispose() {} }) };
    let resolveScroll!: (state: { lines: number; position: number; rows: number }) => void;
    const api = {
      getTerminalScrollState: vi.fn().mockResolvedValue({ lines: 100, position: 100, rows: 24 }),
      scrollTerminal: vi.fn().mockImplementationOnce(() => new Promise(done => { resolveScroll = done; })),
    };
    const update = vi.fn();
    const scroller = bindTerminalScrolling(instance as unknown as Terminal, surface as unknown as HTMLElement, 'tmux', 'id', api, update, vi.fn(), () => true);
    try {
      await vi.waitFor(() => expect(update).toHaveBeenCalledWith({ lines: 100, position: 100, rows: 24 }));
      surface.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), { deltaY: -5, deltaMode: 1 }));
      expect(update).toHaveBeenLastCalledWith({ lines: 100, position: 95, rows: 24 });
      resolveScroll({ lines: 100, position: 95, rows: 24 });
      await Promise.resolve();
    } finally { scroller.dispose(); }
  });
});

describe('pending tmux gestures', () => {
  it('does not bounce to an older response while wheel events are queued', async () => {
    const f = fixture('alternate', 'tmux');
    try {
      await Promise.resolve();
      f.api.scrollTerminal.mockResolvedValueOnce({ lines: 100, position: 97, rows: 24 })
        .mockResolvedValueOnce({ lines: 100, position: 91, rows: 24 });
      f.wheel(-3, 1); f.wheel(-3, 1); f.wheel(-3, 1);
      await Promise.resolve(); await Promise.resolve();
      expect(f.update.mock.calls.map(([state]) => state.position)).toEqual([100, 97, 94, 91]);
    } finally { f.scroller.dispose(); }
  });
  it('drops unsent gestures when typing and ignores the pending reply', async () => {
    const f = fixture('alternate', 'tmux');
    try {
      await Promise.resolve();
      f.wheel(-3, 1); f.wheel(-3, 1);
      f.scroller.input();
      await Promise.resolve(); await Promise.resolve();
      expect(f.api.scrollTerminal).toHaveBeenCalledTimes(1);
      expect(f.update.mock.calls.at(-1)?.[0].position).toBe(100);
    } finally { f.scroller.dispose(); }
  });
  it('combines an absolute drag with subsequent relative movements', async () => {
    const f = fixture('alternate', 'tmux');
    try {
      await Promise.resolve();
      f.wheel(-3, 1); f.scroller.setPosition(40); f.wheel(2, 1);
      await Promise.resolve();
      expect(f.api.scrollTerminal).toHaveBeenLastCalledWith('id', 42, false);
    } finally { f.scroller.dispose(); }
  });
});
