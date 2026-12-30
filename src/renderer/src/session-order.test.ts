import { describe, expect, it } from 'vitest';
import { moveSession, orderedSessions, orderKey } from './session-order';
import { groupTabs } from './workspace';

const sessions = [{ name: 'a' }, { name: 'b', group: 'dev' }, { name: 'c', group: 'dev' }, { name: 'd' }];
describe('sidebar order', () => {
  it('moves full groups and individual members without changing membership', () => {
    const groups = groupTabs(sessions);
    expect(moveSession(groups, undefined, 1, 0)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveSession(groups, undefined, 0, 2)).toEqual(['b', 'c', 'd', 'a']);
    expect(moveSession(groups, 'dev', 1, 0)).toEqual(['a', 'c', 'b', 'd']);
    expect(groups[1].items.map(t => t.name)).toEqual(['b', 'c']);
  });
  it('ignores duplicate and stale names and appends new sessions on refresh', () => {
    const sorted = orderedSessions(sessions, ['c', 'gone', 'b', 'c']);
    expect(sorted.map(t => t.name)).toEqual(['c', 'b', 'a', 'd']);
  });
  it('scopes temporary connections by endpoint and saved hosts by alias', () => {
    const input = { connectionId: 'dev', host: 'example.com', port: 22, username: 'dev', authMethod: 'auto' as const };
    expect(orderKey(input)).toBe(orderKey({ ...input, connectionId: 'new' }));
    expect(orderKey(input)).not.toBe(orderKey({ ...input, username: 'different' }));
    expect(orderKey({ ...input, alias: 'Dev' })).toBe(orderKey({ ...input, alias: 'dev', host: 'new' }));
  });
});
