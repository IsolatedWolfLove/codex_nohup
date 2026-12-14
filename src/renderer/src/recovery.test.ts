import { describe, expect, it, vi } from 'vitest';
import { restoreTabs } from './recovery';
import type { SavedTab } from './workspace';
import type { PersistentSession, TerminalOpened } from '../../shared/contracts';

const tabs: SavedTab[] = Array.from({ length: 6 }, (_, i) => ({ key: 'k' + i, name: 't' + i, connectionId: 'c', cwd: '~' }));
const sessions: PersistentSession[] = tabs.map(tab => ({ name: tab.name, backend: 'tmux', attached: false }));
const opened = (name: string): TerminalOpened => ({ sessionName: name, terminalId: 'id-' + name, backend: 'tmux' });

describe('workspace recovery', () => {
  it('bounds concurrency, publishes the active tab first and isolates a slow or failed PTY', async () => {
    const pending = new Map<string, (result: TerminalOpened) => void>();
    const api = {
      openSession: vi.fn(({ name }: { name: string }) => new Promise<TerminalOpened>(resolve => pending.set(name, resolve))),
      closeTerminal: vi.fn(async () => {}),
    };
    const ready = vi.fn(), failed = vi.fn();
    let active = 'k4';
    const result = restoreTabs(api, tabs, { sessions, current: () => true, active: () => active, opened: ready, failed });
    expect([...pending.keys()]).toEqual(['t4', 't0', 't1']);
    expect(api.openSession).toHaveBeenCalledWith(expect.objectContaining({ name: 't4', existingOnly: true }));
    active = 'k5';
    pending.get('t4')!(opened('t4'));
    await Promise.resolve();
    expect(ready).toHaveBeenCalledWith(tabs[4], opened('t4'));
    expect(pending.has('t5')).toBe(true);
    api.openSession.mockRejectedValueOnce(Error('one error')).mockResolvedValueOnce(opened('t3'));
    for (const [key, resolve] of pending) resolve(opened(key));
    await result;
    expect(failed).toHaveBeenCalledExactlyOnceWith(tabs[2], 'one error');
    expect(ready).toHaveBeenCalledTimes(5);
  });

  it('never recreates missing sessions and closes late opens after tab closure or reconnect', async () => {
    let current = true;
    const api = {
      openSession: vi.fn(async () => opened('t1')),
      closeTerminal: vi.fn(async () => {}),
    };
    const failed = vi.fn(), ready = vi.fn();
    const result = restoreTabs(api, tabs.slice(0, 2), { sessions: sessions.slice(1), current: () => current, active: () => '', opened: ready, failed });
    current = false;
    await result;
    expect(failed).toHaveBeenCalledTimes(1);
    expect(ready).not.toHaveBeenCalled();
    expect(api.openSession).toHaveBeenCalledTimes(1);
    expect(api.closeTerminal).toHaveBeenCalledWith('id-t1');
  });

  it('allows unambiguous screen aliases but never guesses which session to use', async () => {
    const api = { openSession: vi.fn(async () => opened('t0')), closeTerminal: vi.fn(async () => {}) };
    const failed = vi.fn();
    await restoreTabs(api, tabs.slice(0, 2), {
      sessions: ['123.t0', '124.t1', '125.t1'].map(name => ({ name, backend: 'screen', attached: false })),
      current: () => true, active: () => null, opened: vi.fn(), failed,
    });
    expect(api.openSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: '123.t0' }));
    expect(failed).toHaveBeenCalledWith(tabs[1], expect.stringContaining('多个'));
  });
});
