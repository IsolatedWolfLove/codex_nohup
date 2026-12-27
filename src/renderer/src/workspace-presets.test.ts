import { describe, expect, it } from 'vitest';
import { dropPane, leaves, singlePane, type PaneView } from './panes';
import type { OpenTerminal, ServerConnection } from './use-workspace';
import { mergePreset, snapshot } from './workspace-presets';
import { routeNames } from './HostMap';

const host: ServerConnection = {
  input: { connectionId: 'old', alias: 'GPU', host: 'gpu', username: 'user', authMethod: 'auto', port: 22,
    password: 'secret-pw', passphrase: 'secret-key' },
  info: null, status: '等待恢复',
};
const tab: OpenTerminal = { key: 'a', connectionId: 'old', name: 'train', cwd: '~', id: 'private-pty', backend: 'tmux' };
const pair: PaneView = { root: { axis: 'rows', children: [{ id: 0, key: 'a' }, { id: 1, key: 'b' }] }, focus: 0 };

describe('named workspaces', () => {
  const saved = snapshot([host], [tab, { ...tab, key: 'b', name: 'logs' }], pair, 'old', ['test']);
  it('saves layout metadata without credentials or PTY handles', () => {
    expect(JSON.stringify(saved)).not.toMatch(/secret|password|passphrase|private-pty/);
    expect(saved.view).toEqual(pair);
    const plan = mergePreset(saved, [], []);
    expect(plan.fresh).toHaveLength(1);
    expect(plan.missing.map(t => t.name)).toEqual(['train', 'logs']);
    expect(plan.all.every(t => t.id === '')).toBe(true);
  });
  it('matches a reconnected SSH alias, keeps new tabs and never duplicates a live session', () => {
    const input = { ...host.input, connectionId: 'new', alias: 'gpu' };
    const live = { ...tab, key: 'live', connectionId: 'new' };
    const extra = { ...live, key: 'b', name: 'extra' };
    const plan = mergePreset(saved, [{ ...host, input }], [live, extra]);
    expect(plan.fresh).toHaveLength(0);
    expect(plan.selected).toBe('new');
    expect(plan.all).toHaveLength(3);
    expect(plan.all[0].id).toBe(live.id);
    expect(plan.missing).toHaveLength(1);
    expect(plan.missing[0].connectionId).toBe('new');
    expect(plan.missing[0].key).not.toBe(extra.key);
    expect(leaves(plan.view.root).map(p => p.key)).toEqual(['live', plan.missing[0].key]);
  });
  it('splits a single pane, swaps visible sessions, and rejects missing targets', () => {
    const split = dropPane(singlePane('a'), 'b', 0, 'rows');
    expect(split).toEqual({ ...pair, focus: 1 });
    expect(dropPane(pair, 'a', 1, 'columns')).toEqual({
      root: { axis: 'rows', children: [{ id: 0, key: 'b' }, { id: 1, key: 'a' }] }, focus: 1,
    });
    expect(dropPane(pair, 'c', 9, 'columns')).toBe(pair);
    expect(leaves(dropPane(pair, 'c', 1, 'rows').root).map(p => p.key)).toEqual(['a', 'c']);
  });
  it('retries failed tabs while leaving an in-flight restore and unrelated hosts alone', () => {
    const pending = { ...tab, key: 'b', name: 'logs', id: '' };
    const other = { ...host, input: { ...host.input, alias: 'test', connectionId: 'test' } };
    const plan = mergePreset(saved, [host, other], [{ ...tab, id: '', restoreError: 'offline' }, pending]);
    expect(plan.missing.map(t => t.name)).toEqual(['train']);
    expect(plan.all[0].restoreError).toBeUndefined();
    expect([...plan.reconnect]).toEqual(['old']);
  });
  it('expands only the first hop of a comma list, matching SSH configuration rules', () => {
    const target = { alias: 'dev', host: 'dev', port: 22, proxyJump: 'ops@one:2222,two' };
    const config = new Map([['one', { ...target, alias: 'one', proxyJump: 'outer' }], ['two', { ...target, alias: 'two', proxyJump: 'other' }]]);
    expect(routeNames(target, config)).toEqual(['outer', 'ops@one:2222', 'two']);
    expect(routeNames({ ...target, proxyJump: 'none' }, config)).toEqual([]);
  });
});

it('restores unopened group assignments to a remapped host without starting a session', () => {
  const unopened = [{ connectionId: 'old', name: 'logs', group: '项目' }];
  const saved = snapshot([host], [], singlePane(null), 'old', ['项目'], unopened);
  const current = { ...host, input: { ...host.input, connectionId: 'new' } };
  const plan = mergePreset(saved, [current], []);
  expect(plan.unopened).toEqual([{ connectionId: 'new', name: 'logs', group: '项目' }]);
  expect(plan.missing).toEqual([]);
  const open = { ...tab, name: 'logs', connectionId: 'new' };
  expect(mergePreset(saved, [current], [open]).all).toEqual([{ ...open, group: '项目' }]);
});
