import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { indexSessions, RecoveryJob, requiresManualRetry, restoreTabs } from './recovery';
import type { SavedTab } from './workspace';
import type { PersistentSession, TerminalOpened } from '../../shared/contracts';

const tabs: SavedTab[] = Array.from({ length: 6 }, (_, i) => ({ key: 'k' + i, name: 't' + i, connectionId: 'c', cwd: '~' }));
const sessions: PersistentSession[] = tabs.map(tab => ({ name: tab.name, backend: 'tmux', attached: false }));
const opened = (name: string): TerminalOpened => ({ sessionName: name, terminalId: 'id-' + name, backend: 'tmux' });

describe('connection retries', () => {
  it('pauses on missing aliases or configuration errors while retrying network failures', () => {
    expect(requiresManualRetry('SSH 配置中找不到主机 "prod"，请检查 Host 和 Include 后重试')).toBe(true);
    expect(requiresManualRetry('SSH 配置错误：dev 的 ProxyJump 配置错误')).toBe(true);
    expect(requiresManualRetry('未信任服务器主机密钥')).toBe(true);
    expect(requiresManualRetry('第 2 台跳板机 gateway 连接失败：i/o timeout')).toBe(false);
  });

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('immediately skips the countdown once and ignores clicks during a connection', async () => {
    const job = new RecoveryJob();
    let finish!: () => void;
    const connect = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    job.schedule(30000, connect);
    vi.advanceTimersByTime(1000);
    expect(connect).not.toHaveBeenCalled();
    job.retryNow();
    expect(connect).toHaveBeenCalledOnce();
    job.retryNow();
    vi.advanceTimersByTime(30000);
    expect(connect).toHaveBeenCalledOnce();
    finish();
    await connect.mock.results[0].value;
  });

  it('keeps the next automatic retry independent of a skipped timeout', () => {
    const job = new RecoveryJob();
    const connect = vi.fn();
    job.schedule(1000, () => job.schedule(2000, connect));
    job.retryNow();
    vi.advanceTimersByTime(1999);
    expect(connect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    job.retryNow();
    expect(connect).toHaveBeenCalledOnce();
  });

  it('stops both timed and manual retries after disconnect or unmount', () => {
    const job = new RecoveryJob();
    const connect = vi.fn();
    job.schedule(1000, connect);
    job.cancel();
    job.retryNow();
    job.schedule(1000, connect);
    vi.runAllTimers();
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('workspace recovery', () => {
  it('matches complete screen aliases and preserves exact targets when they overlap', () => {
    const rows: PersistentSession[] = ['12.dev', '13.12.dev', '14.train.dev', '15.train.dev'].map(name =>
      ({ name, backend: 'screen', attached: false }));
    const index = indexSessions(rows);
    expect(index.get('12.dev')).toEqual([rows[0]]);
    expect(index.get('dev')).toEqual([rows[0]]);
    expect(index.get('train.dev')).toEqual(rows.slice(2));
    expect(index.has('train')).toBe(false);
  });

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
