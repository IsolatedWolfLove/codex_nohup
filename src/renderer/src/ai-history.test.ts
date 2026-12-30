import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReceivedResults, monitorKey } from './ai-history';
import { activity, activityKey, activityLabel, liveWait } from './activity';

const input = { connectionId: 'id', host: 'host', username: 'user', port: 22, authMethod: 'auto' as const };
const info = { connectionId: 'id', host: 'host', platform: 'linux' as const, backend: 'tmux' as const, serverIdentity: 'verified' };
const server = { input, info, status: '' };
const row = (n: number) => ({ tool: 'codex' as const, eventId: String(n).padStart(32, '0') });

describe('AI status recovery', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value) });
  });
  afterEach(() => vi.unstubAllGlobals());
  it('uses verified host identity across logins and keeps unrelated accounts and machines separate', () => {
    const other = { ...server, info: { ...info, serverIdentity: 'different' } };
    const reconnect = { ...server, input: { ...input, connectionId: 'new' } };
    expect(monitorKey(server)).toBe(monitorKey(reconnect));
    expect(monitorKey(server)).not.toBe(monitorKey(other));
    expect(monitorKey({ ...server, input: { ...input, local: true } })).not.toBe(monitorKey(server));
    const history = new ReceivedResults();
    expect(history.take(server, [row(1), row(1), row(2)])).toHaveLength(2);
    expect(new ReceivedResults().take(reconnect, [row(1), row(2)])).toHaveLength(0);
    expect(history.take(other, [row(1)])).toHaveLength(1);
    expect(new ReceivedResults().take(reconnect, [{ ...row(1), tool: 'agy' }])).toHaveLength(1);
  });
  it('bounds device storage without retaining chat metadata and works in memory on storage errors', () => {
    const rows = Array.from({ length: 220 }, (_, i) => ({ ...row(i), sessionName: 'private', prompt: 'private' }));
    const history = new ReceivedResults();
    history.take(server, rows);
    expect(store.size).toBe(1);
    const stored = [...store.values()][0];
    expect(stored).not.toContain('private');
    expect(JSON.parse(stored)).toHaveLength(128);
    expect(new ReceivedResults().take(server, rows.slice(-100))).toHaveLength(0);
    vi.stubGlobal('localStorage', null);
    expect(history.take(server, [row(350)])).toHaveLength(1);
    expect(history.take(server, [row(350)])).toHaveLength(0);
  });
  it('keeps session keys stable across PTYs, separates hosts and preserves elapsed time after confirmation', () => {
    const key = activityKey({ connectionId: 'one', name: 'work' });
    expect(activityKey({ connectionId: 'one', name: '521.work', backend: 'screen' })).toBe(key);
    expect(activityKey({ connectionId: 'two', name: 'work' })).not.toBe(key);
    const stale = { ...activity(undefined, 'codex', 'running', 100)!, stale: true };
    expect(activityLabel(stale)).toContain('待校准');
    expect(liveWait({ ...stale, phase: 'waiting' })).toBe(false);
    const renewed = activity(stale, 'codex', 'running', 2000);
    expect(renewed?.start).toBe(100);
    expect(renewed?.stale).toBeFalsy();
  });
});
