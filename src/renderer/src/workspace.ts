import { focusedPane, restorePanes, type PaneView } from './panes';
import type { ConnectInput, PersistentSession } from '../../shared/contracts';
import { indexSessions } from './recovery';

export type Layout = 'single' | 'columns' | 'rows' | 'grid';
export interface SavedTab { key: string; connectionId: string; name: string; cwd: string; label?: string; group?: string }
export const tabLabel = (tab: Pick<SavedTab, 'name' | 'label'>) => tab.label || tab.name;
export const tabDescription = (tab: Pick<SavedTab, 'name' | 'label' | 'group'>) => [tab.group, tab.label, tab.name].filter(Boolean).join(' · ');

function field(value: unknown, limit: number) {
  if (typeof value !== 'string') return undefined;
  return value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, limit) || undefined;
}

export const sessionLabel = (value: unknown) => field(value, 48);

export function savedTab(tab: SavedTab): SavedTab {
  const { key, connectionId, name, cwd } = tab;
  return { key, connectionId, name, cwd, label: sessionLabel(tab.label), group: field(tab.group, 24) };
}

// Keep terminal and pane identities stable. Only reorder the headers in the tab bar.
export function groupTabs<T extends { group?: string }>(tabs: T[]) {
  const groups = new Map<string, T[]>();
  const sections: { name?: string; items: T[] }[] = [];
  for (const tab of tabs) {
    if (!tab.group) { sections.push({ items: [tab] }); continue; }
    let items = groups.get(tab.group);
    if (!items) {
      items = []; groups.set(tab.group, items);
      sections.push({ name: tab.group, items });
    }
    items.push(tab);
  }
  return sections;
}

export function updateTab<T extends SavedTab>(tabs: T[], key: string, label: string, group: string, wholeGroup: boolean): T[] {
  const target = tabs.find(t => t.key === key);
  if (!target) return tabs;
  const next = field(group, 24);
  return tabs.map(tab => {
    if (tab.key === key) return { ...tab, label: sessionLabel(label), group: next };
    if (wholeGroup && target.group && tab.group === target.group) return { ...tab, group: next };
    return tab;
  });
}
// A persistent session can belong to a group before it has an open PTY.
// Only keep these extra records for sessions without a tab.
export interface SessionGroup { connectionId: string; name: string; group: string }
export const groupName = (value: unknown) => field(value, 24);
export const sessionKey = (id: string, name: string) => JSON.stringify([id, name]);
export function groupNames(items: { group?: string }[]) {
  return [...new Set(items.flatMap(item => item.group ? [item.group] : []))];
}

export function assignSessions<T extends SavedTab>(tabs: T[], unopened: SessionGroup[], connectionId: string,
  names: string[], value: string) {
  const remaining = new Set(names);
  const group = groupName(value);
  const next = tabs.map(tab => {
    if (tab.connectionId !== connectionId || !remaining.delete(tab.name) || tab.group === group) return tab;
    return { ...tab, group };
  });
  const selected = new Set(names);
  const others = unopened.filter(item => item.connectionId !== connectionId || !selected.has(item.name));
  if (group) for (const name of remaining) others.push({ connectionId, name, group });
  return { tabs: next, unopened: others };
}

export interface SavedWorkspace {
  view: PaneView;
  active: string | null;
  layout: Layout;
  servers: ConnectInput[];
  tabs: SavedTab[];
  selected: string | null;
  collapsedGroups: string[];
  unopened?: SessionGroup[];
}
export const workspaceKey = 'nohop.workspace.v1';

// SSH config aliases are case-insensitive. Quick connections can intentionally
// use different accounts or keys on the same endpoint.
export function serverKey(input: ConnectInput) {
  if (input.local) return 'local';
  return input.alias ? 'ssh:' + input.alias.toLowerCase() : 'manual:' + input.connectionId;
}

export function sessionHostKey(input: ConnectInput) {
  return input.local || input.alias ? serverKey(input)
    : JSON.stringify([input.username, input.host, input.port, input.proxyJump ?? input.proxyJumpHost]);
}

// Explicit allowlist: passwords and passphrases must never reach localStorage.
export function safeConnection(input: ConnectInput): ConnectInput {
  return { local: input.local === true, connectionId: input.connectionId, alias: input.alias, host: input.host,
    port: input.port, username: input.username, authMethod: input.authMethod,
    privateKeyPath: input.privateKeyPath, proxyJumpHost: input.proxyJumpHost,
    privateKeyPaths: Array.isArray(input.privateKeyPaths) ? input.privateKeyPaths.filter(p => typeof p === 'string') : undefined,
    proxyJump: typeof input.proxyJump === 'string' ? input.proxyJump : undefined,
    proxyJumpPort: input.proxyJumpPort, proxyJumpUser: input.proxyJumpUser, proxyJumpKey: input.proxyJumpKey };
}
export function readWorkspace(raw: string | null, snapshot = false): (SavedWorkspace & { mergedIds: Map<string, string> }) | null {
  try {
    const value = JSON.parse(raw ?? 'null');
    if (!value || !Array.isArray(value.servers) || !Array.isArray(value.tabs)) return null;
    const byHost = new Map<string, ConnectInput>();
    const mergedIds = new Map<string, string>();
    const ids = new Set<string>();
    for (const s of value.servers) {
      if (!s || typeof s.connectionId !== 'string' || !/^[\w-]+$/.test(s.connectionId) || ids.has(s.connectionId) ||
          typeof s.host !== 'string' || typeof s.username !== 'string' || (s.alias != null && typeof s.alias !== 'string') ||
          !Number.isInteger(s.port) || s.port < 1 || s.port > 65535 || !['auto', 'password', 'privateKey', 'agent'].includes(s.authMethod)) continue;
      ids.add(s.connectionId);
      const input = safeConnection(s);
      const key = serverKey(input);
      const existing = byHost.get(key);
      if (existing) mergedIds.set(input.connectionId, existing.connectionId);
      else byHost.set(key, input);
    }
    const servers = [...byHost.values()];
    const bySession = new Map<string, SavedTab>();
    const keys = new Map<string, string>();
    for (const t of value.tabs) {
      if (!t || typeof t.key !== 'string' || !t.key || keys.has(t.key) || !ids.has(t.connectionId) || typeof t.name !== 'string' || typeof t.cwd !== 'string') continue;
      const connectionId = mergedIds.get(t.connectionId) ?? t.connectionId;
      const identity = sessionKey(connectionId, t.name);
      const existing = bySession.get(identity);
      if (!existing) bySession.set(identity, savedTab({ ...t, connectionId }));
      keys.set(t.key, existing?.key ?? t.key);
    }
    const tabs = [...bySession.values()];
    const records = new Map<string, SessionGroup>();
    if (Array.isArray(value.unopened)) for (const item of value.unopened) {
      if (!item || !ids.has(item.connectionId) || typeof item.name !== 'string' || !item.name) continue;
      const connectionId = mergedIds.get(item.connectionId) ?? item.connectionId;
      const key = sessionKey(connectionId, item.name);
      const group = groupName(item.group);
      if (group && !bySession.has(key)) records.set(key, { connectionId, name: item.name, group });
    }
    const unopened = [...records.values()];
    const names = groupNames([...tabs, ...unopened]);
    // Previous workspaces expanded groups on every edit, so only a saved
    // layout or a deliberate expansion should opt out of the new default.
    const collapsedGroups = Array.isArray(value.expandedGroups)
      ? names.filter(name => !value.expandedGroups.includes(name))
      : names.filter(name => !snapshot || !Array.isArray(value.collapsedGroups) || value.collapsedGroups.includes(name));
    const selected = ids.has(value.selected) ? mergedIds.get(value.selected) ?? value.selected : servers[0]?.connectionId ?? null;
    const layout: Layout = ['single', 'columns', 'rows', 'grid'].includes(value.layout) ? value.layout : 'single';
    const active = keys.get(value.active) ?? tabs.find(t => t.connectionId === selected)?.key ?? tabs[0]?.key ?? null;
    const view = restorePanes(value.view, active, keys);
    return { servers, tabs, unopened, collapsedGroups, mergedIds, selected, layout, view, active: focusedPane(view).key };
  } catch { return null; }
}
export const reconnectDelay = (attempt: number) => Math.min(30000, 1000 * 2 ** Math.min(attempt, 5));

export function newSessionName(raw: string, backend?: string) {
  const trimmed = raw.trim();
  const name = backend === 'tmux' ? trimmed.replaceAll('.', '_') : trimmed;
  const error = [...name].length > 60 ? '会话名称不能超过 60 个字符'
    : name && (name.startsWith('-') || !/^[\p{L}\p{M}\p{N}_.-]+$/u.test(name))
      ? '请使用文字、数字、下划线、短横线或点，不能以短横线开头' : '';
  return { name, error, changed: name !== trimmed };
}

export function suggestSessionName(names: string[]) {
  const taken = new Set(names);
  let name = 'nohop-work';
  for (let i = 2; taken.has(name); i++) name = `nohop-work-${i}`;
  return name;
}

// A tab with an exited PTY is not evidence that the name is still occupied.
// Conversely, an attached PTY can be newer than the last list from the host.
export function sessionNamePlan(sessions: PersistentSession[], tabs: Iterable<{
  name: string; backend: string; ended?: boolean; restoreError?: string; parked?: boolean;
}>) {
  const listed = indexSessions(sessions);
  const attached: string[] = [], open: string[] = [];
  for (const tab of tabs) {
    if (tab.ended || tab.restoreError) continue;
    const name = tab.backend === 'screen' ? tab.name.replace(/^\d+\./, '') : tab.name;
    open.push(name);
    if (!tab.parked) attached.push(name);
  }
  const name = suggestSessionName([...listed.keys(), ...open]);
  const earlier = listed.get(suggestSessionName(open));
  return {
    name,
    // Recheck only if a lower number depends on a cached or sleeping session.
    verify: name !== suggestSessionName(attached),
    resume: earlier?.length === 1 ? earlier[0] : undefined,
  };
}
