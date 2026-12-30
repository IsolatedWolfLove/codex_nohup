import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeMinutesKey, idleTabs, readCloseMinutes } from './idle-tabs';

const tabs = ['active', 'split', 'detached', 'old', 'recent'].map(key => ({
  key, name: key, cwd: '', connectionId: 'dev', backend: 'tmux', id: key, parked: key === 'old',
}));
const visible = new Set(['active', 'split']);
const detached = new Set(['detached']);
const minute = 60_000;

describe('background tab deadlines', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('defaults to 30 minutes and accepts an explicit opt-out', () => {
    expect(readCloseMinutes()).toBe(30);
    const getItem = vi.fn().mockReturnValue('0');
    vi.stubGlobal('localStorage', { getItem });
    expect(readCloseMinutes()).toBe(0);
    expect(getItem).toHaveBeenCalledWith(closeMinutesKey);
    getItem.mockReturnValue('15');
    expect(readCloseMinutes()).toBe(15);
    getItem.mockReturnValue('-3');
    expect(readCloseMinutes()).toBe(30);
  });
  it('only expires hidden tabs, preserving deadlines across PTY changes', () => {
    const since = new Map(tabs.map(t => [t.key, t.key === 'recent' ? 10 * minute : 0]));
    const { hidden, expired, delay } = idleTabs(tabs, visible, detached, since, 30, 30 * minute);
    expect(expired).toEqual([tabs[3]]);
    expect(delay).toBe(10 * minute);
    expect([...hidden]).toEqual([['recent', 10 * minute]]);
    const resumed = [{ ...tabs[4], id: 'new' }];
    expect(idleTabs(resumed, visible, detached, hidden, 30, 40 * minute).expired).toEqual(resumed);
  });
  it('restarts the countdown on leaving a visible pane and cancels it when disabled', () => {
    const first = idleTabs(tabs, visible, detached, new Map(), 30, 0);
    const visit = idleTabs(tabs, new Set(['old']), detached, first.hidden, 30, 29 * minute);
    const back = idleTabs(tabs, visible, detached, visit.hidden, 30, 31 * minute);
    expect(back.expired).toEqual([tabs[4]]);
    expect(back.delay).toBe(30 * minute);
    expect(idleTabs(tabs, visible, detached, back.hidden, 0, 62 * minute))
      .toEqual({ hidden: new Map(), expired: [], delay: Infinity });
  });
});
