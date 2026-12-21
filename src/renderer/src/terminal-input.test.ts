import type { Terminal } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';
import { bindTerminalInput } from './terminal-input';

class FakeEvent {
  defaultPrevented = false;
  propagationStopped = false;
  target: unknown;
  constructor(public type: string, init: Record<string, unknown> = {}) {
    Object.assign(this, init);
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
}

function createHarness() {
  const listeners = new Map<string, Set<(event: FakeEvent) => void>>();
  const textarea = { value: '', style: { left: '0px', top: '0px', height: '16px', lineHeight: '16px' } };
  const surface = {
    querySelector: () => null,
    addEventListener(type: string, fn: (event: FakeEvent) => void, options?: { signal?: AbortSignal }) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
      options?.signal?.addEventListener('abort', () => set.delete(fn));
    },
  };
  const sent: string[] = [];
  let onKeyHandler: ((arg: { key: string; domEvent: KeyboardEvent }) => void) | undefined;
  const terminal = {
    textarea,
    options: { fontFamily: 'monospace', fontSize: 14 },
    onRender: () => ({ dispose() {} }),
    onKey: (fn: (arg: { key: string; domEvent: KeyboardEvent }) => void) => {
      onKeyHandler = fn;
      return { dispose() { onKeyHandler = undefined; } };
    },
    input: (data: string) => { sent.push(data); },
  };
  const hooks = { keydown: vi.fn(), textInput: vi.fn(), repaint: vi.fn() };
  const binding = bindTerminalInput(terminal as unknown as Terminal, surface as unknown as HTMLElement, hooks);
  const dispatch = (type: string, init: Record<string, unknown> = {}) => {
    const event = new FakeEvent(type, { target: textarea, ...init });
    for (const fn of listeners.get(type) ?? []) fn(event);
    return event;
  };
  const emitXtermKey = (key: string) => {
    onKeyHandler?.({ key, domEvent: {} as KeyboardEvent });
  };
  return { textarea, sent, hooks, binding, dispatch, emitXtermKey };
}

describe('bindTerminalInput', () => {
  it('keeps Shift+Tab and Tab inside the terminal even when WebKitGTK or IME reports Process/Unidentified/ISO_Left_Tab', () => {
    const { sent, hooks, dispatch, binding } = createHarness();

    const normal = dispatch('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, shiftKey: true });
    expect(normal.defaultPrevented).toBe(true);
    expect(normal.propagationStopped).toBe(false);
    expect(hooks.keydown).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);

    const imeProcess = dispatch('keydown', { key: 'Process', code: 'Tab', keyCode: 229, shiftKey: true });
    expect(imeProcess.defaultPrevented).toBe(true);
    expect(imeProcess.propagationStopped).toBe(true);

    const unidentified = dispatch('keydown', { key: 'Unidentified', code: 'Tab', keyCode: 0, shiftKey: true });
    expect(unidentified.defaultPrevented).toBe(true);
    expect(unidentified.propagationStopped).toBe(true);

    const isoLeftTab = dispatch('keydown', { key: 'ISO_Left_Tab', code: 'Tab', keyCode: 0, shiftKey: false });
    expect(isoLeftTab.defaultPrevented).toBe(true);
    expect(isoLeftTab.propagationStopped).toBe(true);

    const imeTab = dispatch('keydown', { key: 'Process', code: 'Tab', keyCode: 229, shiftKey: false });
    expect(imeTab.defaultPrevented).toBe(true);
    expect(imeTab.propagationStopped).toBe(true);

    expect(sent).toEqual(['\x1b[Z', '\x1b[Z', '\x1b[Z', '\t']);

    // While composing a candidate list, Tab belongs to the IME.
    dispatch('compositionstart');
    const candidateTab = dispatch('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, shiftKey: true });
    expect(candidateTab.defaultPrevented).toBe(false);
    expect(candidateTab.propagationStopped).toBe(true);
    expect(sent).toEqual(['\x1b[Z', '\x1b[Z', '\x1b[Z', '\t']);

    binding.dispose();
  });

  it('forwards Chinese punctuation on Linux WebKitGTK across insertFromComposition, null data, isComposing and compositionend variants', () => {
    const { textarea, sent, dispatch, binding } = createHarness();

    // insertFromComposition with isComposing: true and no compositionstart
    dispatch('keydown', { key: 'Process', keyCode: 229 });
    textarea.value += '，';
    const comma = dispatch('input', { inputType: 'insertFromComposition', data: '，', isComposing: true });
    expect(comma.propagationStopped).toBe(true);
    dispatch('keyup', { key: 'Process', keyCode: 229 });

    // insertReplacementText
    dispatch('keydown', { key: 'Unidentified', keyCode: 0 });
    textarea.value += '。';
    dispatch('input', { inputType: 'insertReplacementText', data: '。' });
    dispatch('keyup', { key: 'Unidentified', keyCode: 0 });

    // Plain Event / null data where only textarea.value changes (repeated character too)
    dispatch('keydown', { key: 'Shift', keyCode: 16, shiftKey: true });
    dispatch('keydown', { key: 'Process', keyCode: 229, shiftKey: true });
    textarea.value += '？';
    dispatch('input', { inputType: 'insertText', data: null });
    dispatch('keyup', { key: 'Process', keyCode: 229 });
    dispatch('keyup', { key: 'Shift', keyCode: 16 });

    textarea.value += '？';
    dispatch('input', {}); // undefined inputType and data

    // compositionend without compositionstart + trailing duplicate input
    textarea.value += '，';
    dispatch('compositionend', { data: '，' });
    dispatch('input', { inputType: 'insertFromComposition', data: '，' });

    // compositionstart + compositionend with empty data but committed textarea diff
    dispatch('compositionstart');
    textarea.value += '。';
    dispatch('compositionend', { data: '' });

    // Cancelled composition must send nothing
    dispatch('compositionstart');
    textarea.value += '取消';
    textarea.value = textarea.value.slice(0, -2);
    dispatch('compositionend', { data: '' });

    expect(sent.join('')).toBe('，。？？，。');
    binding.dispose();
  });

  it('deduplicates keys handled by xterm without swallowing fast-rollover IME punctuation', () => {
    const { textarea, sent, dispatch, emitXtermKey, binding } = createHarness();

    // Regular key 'a' handled by xterm + duplicate input event
    dispatch('keydown', { key: 'a', code: 'KeyA', keyCode: 65 });
    emitXtermKey('a');
    textarea.value += 'a';
    const dupA = dispatch('input', { inputType: 'insertText', data: 'a' });
    expect(dupA.propagationStopped).toBe(true);
    expect(sent).toEqual([]);

    // Key rollover: 'b' handled by xterm, then IME commits '，' before 'b' keyup
    dispatch('keydown', { key: 'b', code: 'KeyB', keyCode: 66 });
    emitXtermKey('b');
    textarea.value += '，';
    dispatch('input', { inputType: 'insertFromComposition', data: '，' });
    dispatch('keyup', { key: 'b', keyCode: 66 });

    expect(sent).toEqual(['，']);
    binding.dispose();
  });
});
