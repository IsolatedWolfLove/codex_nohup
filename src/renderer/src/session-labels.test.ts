import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { labelKey, SessionLabels } from './session-labels';

const input = { host: 'server', username: 'dev', port: 22, authMethod: 'auto' as const, connectionId: 'a' };
const info = { connectionId: 'a', host: 'server', platform: 'linux' as const, backend: 'tmux' as const, serverIdentity: 'route' };
const key = labelKey(input, info);
const session = { name: 'work', attached: false, backend: 'tmux' as const };

describe('session labels', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key),
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reuses labels across reconnects but separates accounts, routes and backends', () => {
    expect(labelKey({ ...input, connectionId: 'b' }, { ...info, connectionId: 'b' })).toBe(key);
    expect(labelKey(input, { ...info, serverIdentity: 'other' })).not.toBe(key);
    expect(labelKey(input, { ...info, backend: 'screen' })).not.toBe(key);
    const fallback = { ...info, serverIdentity: undefined };
    expect(labelKey({ ...input, username: 'other' }, fallback)).not.toBe(labelKey(input, fallback));
  });

  it('keeps detached and newly opened sessions and removes confirmed missing ones', () => {
    const labels = new SessionLabels(key, vi.fn());
    labels.set('work', '  实验一  ');
    labels.set('new', '构建');
    labels.set('gone', '旧任务');
    labels.reconcile([session], new Set(['new']));
    const restored = new SessionLabels(key, vi.fn());
    expect(restored.get('work')).toBe('实验一');
    expect(restored.get('new')).toBe('构建');
    expect(restored.get('gone')).toBeUndefined();
    restored.set('work', '   ');
    expect(new SessionLabels(key, vi.fn()).get('work')).toBeUndefined();
  });

  it('binds an unambiguous short screen name to its PID, never the next session with that name', () => {
    const labels = new SessionLabels(key, vi.fn());
    const screen = { ...session, backend: 'screen' as const, name: '123.work' };
    labels.set('work', '任务');
    labels.reconcile([screen], new Set());
    expect(labels.get('123.work')).toBe('任务');
    expect(labels.get('work')).toBe('任务');
    labels.reconcile([{ ...screen, name: '456.work' }], new Set());
    expect(labels.get('work')).toBeUndefined();
  });

  it('remains usable if saving the device preference fails', () => {
    const report = vi.fn();
    const labels = new SessionLabels(key, report);
    vi.stubGlobal('localStorage', null);
    labels.set('work', '本次备注');
    expect(labels.get('work')).toBe('本次备注');
    expect(report).toHaveBeenCalledOnce();
  });
});
