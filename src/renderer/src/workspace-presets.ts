import { focusedPane, paneLayout, restorePanes } from './panes';
import { groupNames, sessionKey, type SessionGroup, readWorkspace, safeConnection, savedTab, serverKey, type SavedWorkspace } from './workspace';
import type { OpenTerminal, ServerConnection } from './use-workspace';

const storage = 'nohop.layouts.v1';
export interface Preset { name: string; saved: SavedWorkspace; at: number }
export function readPresets(): Preset[] {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(storage) ?? '[]');
    if (!Array.isArray(entries)) return [];
    return entries.flatMap(entry => {
      if (!entry || typeof entry.name !== 'string' || !Number.isFinite(entry.at)) return [];
      const saved = readWorkspace(JSON.stringify(entry.saved), true);
      if (!saved?.servers.length) return [];
      const { mergedIds, ...data } = saved;
      return [{ name: entry.name, saved: data, at: entry.at }];
    });
  } catch { return []; }
}
export function writePresets(entries: Preset[]) {
  localStorage.setItem(storage, JSON.stringify(entries.map(({ name, at, saved }) => ({
    name, at, saved: { ...saved, servers: saved.servers.map(safeConnection), tabs: saved.tabs.map(savedTab) },
  }))));
}

// Restoring a layout never disconnects another workspace. Reuse live PTYs and
// remap saved tab keys before applying the tree, including empty split slots.
export function mergePreset(saved: SavedWorkspace, servers: ServerConnection[], tabs: OpenTerminal[]) {
  const byHost = new Map(servers.map(s => [serverKey(s.input), s.input]));
  const ids = new Set(servers.map(s => s.input.connectionId));
  const idMap = new Map<string, string>();
  const fresh = saved.servers.flatMap(s => {
    const current = byHost.get(serverKey(s));
    if (current) { idMap.set(s.connectionId, current.connectionId); return []; }
    const input = safeConnection(s);
    if (ids.has(input.connectionId)) input.connectionId = crypto.randomUUID();
    ids.add(input.connectionId);
    idMap.set(s.connectionId, input.connectionId);
    return [input];
  });
  const existing = new Map(tabs.map(t => [JSON.stringify([t.connectionId, t.name]), t]));
  const used = new Set(tabs.map(t => t.key));
  const keys = new Map<string, string>();
  const missing: OpenTerminal[] = [];
  const targets = saved.tabs.map<OpenTerminal>(t => {
    const connectionId = idMap.get(t.connectionId)!;
    const live = existing.get(JSON.stringify([connectionId, t.name]));
    const key = live?.key ?? (used.has(t.key) ? crypto.randomUUID() : t.key);
    used.add(key); keys.set(t.key, key);
    if (live) {
      const tab = { ...live, label: t.label, group: t.group };
      if (!tab.id && tab.restoreError) {
        tab.restoreError = undefined;
        missing.push(tab);
      }
      return tab;
    }
    const tab = { ...savedTab(t), key, connectionId, id: '', backend: 'none' };
    missing.push(tab);
    return tab;
  });
  const visible = new Set(keys.values());
  const unopened = (saved.unopened ?? []).map(item => ({ ...item, connectionId: idMap.get(item.connectionId)! }));
  const groups = new Map(unopened.map(item => [sessionKey(item.connectionId, item.name), item.group]));
  const all = [...targets, ...tabs.filter(t => !visible.has(t.key)).map(tab => {
    const group = groups.get(sessionKey(tab.connectionId, tab.name));
    return group ? { ...tab, group } : tab;
  })];
  const view = restorePanes(saved.view, saved.active && keys.get(saved.active) || null, keys);
  const selected = targets.find(t => t.key === focusedPane(view).key)?.connectionId
    ?? idMap.get(saved.selected ?? '') ?? servers[0]?.input.connectionId ?? fresh[0]?.connectionId;
  return { all, fresh, view, selected, missing, unopened, restoredGroups: groupNames([...targets, ...unopened]), reconnect: new Set(idMap.values()), collapsedGroups: saved.collapsedGroups };
}

export function snapshot(servers: ServerConnection[], terminals: OpenTerminal[], view: SavedWorkspace['view'],
  selected: string | null, collapsedGroups: string[], unopened: SessionGroup[] = []): SavedWorkspace {
  return { servers: servers.map(s => safeConnection(s.input)), tabs: terminals.map(savedTab),
    view, selected, active: focusedPane(view).key, layout: paneLayout(view), collapsedGroups, unopened };
}
