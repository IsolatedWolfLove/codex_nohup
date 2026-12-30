import { describe, expect, it } from 'vitest';
import { assignSessions, groupTabs, newSessionName, readWorkspace, reconnectDelay, safeConnection, savedTab, sessionNamePlan, suggestSessionName, tabDescription, tabLabel, updateTab, type SavedTab } from './workspace';
import type { ConnectInput } from '../../shared/contracts';

const input: ConnectInput = { connectionId: 'server-a', host: 'example.com', port: 22, username: 'user', authMethod: 'privateKey', privateKeyPath: '/keys/work', password: 'secret-password', passphrase: 'secret-passphrase' };
describe('workspace persistence', () => {
  it('removes secrets on save and when loading previously stored data', () => {
    const safe = safeConnection(input);
    expect(safe).not.toHaveProperty('password');
    expect(safe).not.toHaveProperty('passphrase');
    const saved = readWorkspace(JSON.stringify({ servers: [input], tabs: [] }));
    expect(JSON.stringify(saved)).not.toContain('secret-');
    expect(saved?.servers[0].privateKeyPath).toBe('/keys/work');
  });
  it('keeps temporary SSH routes and key paths on restore without saving the pasted command', () => {
    const route = { privateKeyPaths: ['~/.ssh/work', '/keys/other'], proxyJump: 'gateway,jump:2222' };
    const saved = readWorkspace(JSON.stringify({ servers: [{ ...input, ...route, command: 'secret-command' }], tabs: [] }));
    expect(saved?.servers[0]).toMatchObject(route);
    expect(JSON.stringify(saved)).not.toContain('secret-');
  });
  it('restores multiple hosts, pane order, active pane and layout', () => {
    const tabs = [{ key: 'one', connectionId: 'server-a', name: 'work', cwd: '/work' }, { key: 'two', connectionId: 'server-b', name: 'work', cwd: '/other' }];
    const saved = readWorkspace(JSON.stringify({ servers: [input, { ...input, connectionId: 'server-b' }], tabs, selected: 'server-b', active: 'two', layout: 'columns' }));
    expect(saved?.tabs).toEqual(tabs);
    expect(saved?.selected).toBe('server-b');
    expect(saved?.active).toBe('two');
    expect(saved?.layout).toBe('columns');
    expect(saved?.collapsedGroups).toEqual([]);
  });
  it('merges repeated SSH aliases before restoring sessions and redirects the selected server and active tab', () => {
    const saved = readWorkspace(JSON.stringify({
      servers: [{ ...input, alias: 'dev' }, { ...input, alias: 'other', connectionId: 'b' },
        { ...input, alias: 'DEV', connectionId: 'c' }],
      tabs: [
        { key: 'other', connectionId: 'b', name: 'work', cwd: '' },
        { key: 'first', connectionId: 'server-a', name: 'work', cwd: '/work' },
        { key: 'duplicate', connectionId: 'c', name: 'work', cwd: '/work' },
        { key: 'logs', connectionId: 'c', name: 'logs', cwd: '/var/log', group: 'ops' },
      ],
      selected: 'c', active: 'duplicate', layout: 'grid', collapsedGroups: ['ops'],
    }))!;
    expect(saved.servers.map(s => s.connectionId)).toEqual(['server-a', 'b']);
    expect(saved.mergedIds.get('c')).toBe('server-a');
    expect(saved.tabs.map(t => [t.key, t.connectionId])).toEqual([['other', 'b'], ['first', 'server-a'], ['logs', 'server-a']]);
    expect(saved).toMatchObject({ selected: 'server-a', active: 'first', layout: 'grid', collapsedGroups: ['ops'] });
    expect(readWorkspace(JSON.stringify(saved))?.mergedIds.size).toBe(0);
  });
  it('keeps local, saved SSH and quick connections distinct even with the same visible name', () => {
    const saved = readWorkspace(JSON.stringify({ servers: [
      { ...input, alias: '本机', local: true }, { ...input, alias: '本机', connectionId: 'ssh' },
      { ...input, host: '本机', connectionId: 'quick' },
    ], tabs: [] }));
    expect(saved?.servers.map(s => s.connectionId)).toEqual(['server-a', 'ssh', 'quick']);
  });
  it('discards invalid data and orphaned tabs', () => {
    expect(readWorkspace('{')).toBeNull();
    expect(readWorkspace('null')).toBeNull();
    const saved = readWorkspace(JSON.stringify({ servers: [input, { ...input, connectionId: 'bad:id' }, null], tabs: [{ key: 'lost', connectionId: 'missing', name: 'work', cwd: '' }], layout: 'invalid', selected: 'missing' }));
    expect(saved?.servers).toHaveLength(1);
    expect(saved?.tabs).toEqual([]);
    expect(saved?.layout).toBe('single');
    expect(saved?.selected).toBe('server-a');
  });
  it('backs off reconnection attempts with a 30 second ceiling', () => {
    expect([0, 1, 2, 3, 4, 5, 20].map(reconnectDelay)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });
});

describe('tab names and groups', () => {
  const tabs: SavedTab[] = [
    { key: 'one', connectionId: 'server-a', name: 'work', cwd: '/work' },
    { key: 'two', connectionId: 'server-a', name: 'other', cwd: '' },
    { key: 'three', connectionId: 'server-b', name: 'work', cwd: '/logs', label: '日志', group: '训练' },
  ];

  it('saves only local display metadata and ignores unknown or stale data on restore', () => {
    const live = { ...tabs[0], id: 'old-terminal', backend: 'tmux', label: ' 主模型\n ', group: ' 训练 ', password: 'secret' };
    const stored = savedTab(live);
    expect(stored).toEqual({ ...tabs[0], label: '主模型', group: '训练' });
    const saved = readWorkspace(JSON.stringify({
      servers: [input], tabs: [live, { ...tabs[1], label: 42, group: {} }], collapsedGroups: ['训练', '旧分组', false],
    }))!;
    expect(saved.tabs).toEqual([stored, tabs[1]]);
    expect(saved.collapsedGroups).toEqual(['训练']);
    expect(tabDescription(saved.tabs[0])).toBe('训练 · 主模型 · work');
    expect(tabLabel(saved.tabs[1])).toBe('other');
  });

  it('groups tabs across servers without changing pane order or session identities', () => {
    const revised = updateTab(tabs, 'one', '主模型', '训练', false);
    expect(revised.map(({ key, name, connectionId, cwd }) => [key, name, connectionId, cwd]))
      .toEqual(tabs.map(({ key, name, connectionId, cwd }) => [key, name, connectionId, cwd]));
    expect(groupTabs(revised)).toEqual([
      { name: '训练', items: [revised[0], revised[2]] }, { items: [revised[1]] },
    ]);
    expect(revised[2]).toBe(tabs[2]);
    expect(tabLabel(tabs[0])).toBe('work');
  });

  it('supports moving a single tab, renaming a group, and dissolving it without changing sibling labels', () => {
    const grouped = updateTab(tabs, 'one', '主模型', '训练', false);
    expect(updateTab(grouped, 'one', '', '', false)).toEqual(tabs);
    const renamed = updateTab(grouped, 'three', '日志', '实验', true);
    expect(renamed.map(t => t.group)).toEqual(['实验', undefined, '实验']);
    const cleared = updateTab(renamed, 'one', ' ', '', true);
    expect(cleared.map(t => t.group)).toEqual([undefined, undefined, undefined]);
    expect(cleared.map(tabLabel)).toEqual(['work', 'other', '日志']);
    expect(updateTab(cleared, 'missing', 'ignored', 'ignored', true)).toBe(cleared);
  });
});

it('restores a native local connection without turning it into SSH', () => {
  const local: ConnectInput = { connectionId: 'local-desktop', local: true, alias: '本机', host: '本机', port: 22, username: '', authMethod: 'auto' };
  const saved = readWorkspace(JSON.stringify({ servers: [safeConnection(local)], tabs: [{ key: 'native', connectionId: local.connectionId, name: 'work', cwd: '' }] }));
  expect(saved?.servers[0].local).toBe(true);
  expect(saved?.tabs[0].connectionId).toBe(local.connectionId);
});

it('collapses duplicate restored session tabs but keeps different servers separate', () => {
 const tab = { key: 'one', connectionId: 'server-a', name: 'work', cwd: '' };
 const saved = readWorkspace(JSON.stringify({ servers: [input, { ...input, connectionId: 'server-b' }], tabs: [tab, { ...tab, key: 'duplicate' }, { ...tab, key: 'other', connectionId: 'server-b' }], active: 'duplicate' }));
 expect(saved?.tabs.map(t => t.key)).toEqual(['one', 'other']);
 expect(saved?.active).toBe('one');
});

it('picks an unused session name even with gaps and duplicate entries', () => {
  expect(suggestSessionName([])).toBe('nohop-work');
  expect(suggestSessionName(['nohop-work', 'nohop-work-2', 'nohop-work-2', 'nohop-work-4'])).toBe('nohop-work-3');
});

describe('default names in the new session dialog', () => {
  const work = { name: 'nohop-work', backend: 'tmux' as const, attached: false };
  const second = { ...work, name: 'nohop-work-2' };

  it('reclaims the first released slot even if the exited tab is still readable', () => {
    const sessions = Array.from({ length: 10 }, (_, i) => ({ ...work, name: 'nohop-work-' + (i + 2) }));
    expect(sessionNamePlan(sessions, [{ ...work, ended: true }])).toEqual({ name: work.name, verify: false });
    expect(sessionNamePlan([], [{ ...work, restoreError: 'gone' }]).name).toBe(work.name);
    expect(sessionNamePlan([work, ...sessions], [])).toEqual({ name: 'nohop-work-12', verify: true, resume: work });
  });

  it('avoids a probe for occupied live tabs and protects new and sleeping sessions', () => {
    expect(sessionNamePlan([work], [work, second])).toEqual({ name: 'nohop-work-3', verify: false });
    expect(sessionNamePlan([work, second], [work])).toEqual({ name: 'nohop-work-3', verify: true, resume: second });
    expect(sessionNamePlan([work], [{ ...work, parked: true }])).toEqual({ name: second.name, verify: true });
  });

  it('understands screen PIDs and only offers to resume unambiguous sessions', () => {
    const first = { ...work, backend: 'screen' as const, name: '123.nohop-work' };
    expect(sessionNamePlan([first], [])).toEqual({ name: second.name, resume: first, verify: true });
    expect(sessionNamePlan([first], [first])).toEqual({ name: second.name, verify: false });
    expect(sessionNamePlan([first, { ...first, name: '456.nohop-work' }], []).resume).toBeUndefined();
  });
});

it('checks duplicates using the actual tmux name and never silently trims long Unicode names', () => {
  expect(newSessionName('训练', 'tmux').name).toBe('训练');
  expect(newSessionName('评估', 'tmux').name).toBe('评估');
  expect(newSessionName('训练.v1', 'tmux')).toEqual({ name: '训练_v1', changed: true, error: '' });
  expect(newSessionName('训练.v1', 'screen').name).toBe('训练.v1');
  expect(newSessionName('名'.repeat(60), 'tmux').error).toBe('');
  expect(newSessionName('名'.repeat(61), 'tmux').error).toBeTruthy();
});

describe('conversation groups', () => {
  const live: SavedTab & { id: string } = { key: 'one', connectionId: input.connectionId, name: 'work', cwd: '/', id: 'pty', label: '训练' };
  const other = { ...live, key: 'two', connectionId: 'other' };
  it('groups open and unopened sessions without changing PTYs or identically named sessions on another server', () => {
    const result = assignSessions([live, other], [], input.connectionId, ['work', 'logs', 'logs'], ' 项目 A ');
    expect(result.tabs[0]).toEqual({ ...live, group: '项目 A' });
    expect(result.tabs[1]).toBe(other);
    expect(result.unopened).toEqual([{ connectionId: input.connectionId, name: 'logs', group: '项目 A' }]);
    const moved = assignSessions(result.tabs, result.unopened, input.connectionId, ['logs'], '新项目');
    expect(moved.unopened).toHaveLength(1);
    expect(moved.unopened[0].group).toBe('新项目');
    const removed = assignSessions(moved.tabs, moved.unopened, input.connectionId, ['work', 'logs'], ' ');
    expect(removed.unopened).toEqual([]);
    expect(removed.tabs[0].group).toBeUndefined();
  });
  it('defaults to folded and persists explicit expansion, ignoring unrelated metadata and stale memberships', () => {
    const saved = { servers: [input], tabs: [{ ...live, group: '训练' }], unopened: [
      { connectionId: input.connectionId, name: 'logs', group: '实验', password: 'ignored' },
      { connectionId: 'foreign', name: 'logs', group: '旧主机' },
      { connectionId: input.connectionId, name: live.name, group: '重复' },
    ] };
    const state = readWorkspace(JSON.stringify(saved))!;
    expect(state.collapsedGroups).toEqual(['训练', '实验']);
    const legacy = JSON.stringify({ ...saved, collapsedGroups: [] });
    expect(readWorkspace(legacy)?.collapsedGroups).toEqual(['训练', '实验']);
    expect(readWorkspace(legacy, true)?.collapsedGroups).toEqual([]);
    expect(state.unopened).toEqual([{ connectionId: input.connectionId, name: 'logs', group: '实验' }]);
    expect(readWorkspace(JSON.stringify({ ...saved, expandedGroups: ['实验', '已删除'] }))?.collapsedGroups).toEqual(['训练']);
  });
});
