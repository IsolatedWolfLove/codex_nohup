import { focusedPane, restorePanes, type PaneView } from './panes';
import type { ConnectInput } from '../../shared/contracts';

export type Layout = 'single' | 'columns' | 'rows' | 'grid';
export interface SavedTab { key: string; connectionId: string; name: string; cwd: string; label?: string; group?: string }
export const tabLabel = (tab: SavedTab) => tab.label || tab.name;
export const tabDescription = (tab: SavedTab) => [tab.group, tab.label, tab.name].filter(Boolean).join(' · ');

function field(value: unknown, limit: number) {
  if (typeof value !== 'string') return undefined;
  return value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, limit) || undefined;
}

export function savedTab(tab: SavedTab): SavedTab {
  const { key, connectionId, name, cwd } = tab;
  return { key, connectionId, name, cwd, label: field(tab.label, 48), group: field(tab.group, 24) };
}

// Keep terminal and pane identities stable. Only reorder the headers in the tab bar.
export function groupTabs<T extends SavedTab>(tabs: T[]) {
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
    if (tab.key === key) return { ...tab, label: field(label, 48), group: next };
    if (wholeGroup && target.group && tab.group === target.group) return { ...tab, group: next };
    return tab;
  });
}
export interface SavedWorkspace {
  view: PaneView;
  active: string | null;
  layout: Layout;
  servers: ConnectInput[];
  tabs: SavedTab[];
  selected: string | null;
  collapsedGroups: string[];
}
export const workspaceKey = 'nohop.workspace.v1';

// SSH config aliases are case-insensitive. Quick connections can intentionally
// use different accounts or keys on the same endpoint.
export function serverKey(input: ConnectInput) {
  if (input.local) return 'local';
  return input.alias ? 'ssh:' + input.alias.toLowerCase() : 'manual:' + input.connectionId;
}

// Explicit allowlist: passwords and passphrases must never reach localStorage.
export function safeConnection(input: ConnectInput): ConnectInput {
  return { local: input.local === true, connectionId: input.connectionId, alias: input.alias, host: input.host,
    port: input.port, username: input.username, authMethod: input.authMethod,
    privateKeyPath: input.privateKeyPath, proxyJumpHost: input.proxyJumpHost,
    proxyJumpPort: input.proxyJumpPort, proxyJumpUser: input.proxyJumpUser, proxyJumpKey: input.proxyJumpKey };
}
export function readWorkspace(raw: string | null): (SavedWorkspace & { mergedIds: Map<string, string> }) | null {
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
      const identity = JSON.stringify([connectionId, t.name]);
      const existing = bySession.get(identity);
      if (!existing) bySession.set(identity, savedTab({ ...t, connectionId }));
      keys.set(t.key, existing?.key ?? t.key);
    }
    const tabs = [...bySession.values()];
    const collapsedGroups = Array.isArray(value.collapsedGroups)
      ? value.collapsedGroups.filter((group: unknown) => typeof group === 'string' && tabs.some((t: SavedTab) => t.group === group)) : [];
    const selected = ids.has(value.selected) ? mergedIds.get(value.selected) ?? value.selected : servers[0]?.connectionId ?? null;
    const layout: Layout = ['single', 'columns', 'rows', 'grid'].includes(value.layout) ? value.layout : 'single';
    const active = keys.get(value.active) ?? tabs.find(t => t.connectionId === selected)?.key ?? tabs[0]?.key ?? null;
    const view = restorePanes(value.view, active, keys);
    return { servers, tabs, collapsedGroups, mergedIds, selected, layout, view, active: focusedPane(view).key };
  } catch { return null; }
}
export const reconnectDelay = (attempt: number) => Math.min(30000, 1000 * 2 ** Math.min(attempt, 5));

export function suggestSessionName(names: string[]) {
  const taken = new Set(names);
  let name = 'nohop-work';
  for (let i = 2; taken.has(name); i++) name = `nohop-work-${i}`;
  return name;
}
