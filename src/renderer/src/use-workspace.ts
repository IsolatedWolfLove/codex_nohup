import { connectionLog } from './diagnostics';
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { desktop } from './desktop-api';
import { connectionHandle } from './connection-handle';
import { connectionStage, isNextStage } from './connection-progress';
import { errorMessage } from './error-message';
import { defaultCloseMinutes, idleTabs } from './idle-tabs';
import { labelKey, SessionLabels } from './session-labels';
import { setLatency } from './latency';
import { indexSessions, RecoveryJob, requiresManualRetry, restoreTabs } from './recovery';
import { invalidateDirectories } from './directory-requests';
import type { ConnectInput, ConnectionInfo, ConnectionProgress, PersistentSession } from '../../shared/contracts';
import { changeLayout, focusedPane, leaves, paneGeometry, paneLayout, removePanes, selectPane, singlePane, type PaneView } from './panes';
import { assignSessions, groupName, groupNames, groupTabs, sessionKey, updateTab, type SessionGroup, readWorkspace, reconnectDelay, safeConnection, savedTab, workspaceKey, type Layout, type SavedTab } from './workspace';
import { portForwardStore } from './port-forward-store';
import type { mergePreset } from './workspace-presets';

export interface OpenTerminal extends SavedTab { parked?: boolean; ended?: boolean; restoreError?: string; id: string; backend: string; local?: boolean; cols?: number; rows?: number }
export interface ServerConnection { input: ConnectInput; info: ConnectionInfo | null; status: string; error?: string; recoveredAt?: number }

const inactive = (tab: OpenTerminal) => !tab.id || tab.ended || tab.parked;

// A single pane is covered by the launcher when browsing a server with no
// open tab. In split mode all occupied panes stay on screen across servers.
function visibleTabs(view: PaneView, tabs: OpenTerminal[], selected: string | null) {
  const visible = new Set(leaves(view.root).map(p => p.key));
  if (paneLayout(view) === 'single' && !tabs.some(t => visible.has(t.key) && t.connectionId === selected)) visible.clear();
  return visible;
}

export function useWorkspace(report: (message: string) => void, estimateGrid?: () => { cols: number; rows: number } | undefined, detached?: ReadonlySet<string>, idleMinutes = defaultCloseMinutes) {
  const [servers, setServers] = useState<ServerConnection[]>([]);
  const [terminals, setTerminalState] = useState<OpenTerminal[]>([]);
  // Native calls can resolve between a close action and React's next render.
  // Keep the current tab identities synchronously and never invoke native
  // side effects inside a React state updater.
  const tabs = useRef<OpenTerminal[]>([]);
  const setTerminals = useCallback((next: SetStateAction<OpenTerminal[]>) => {
    tabs.current = typeof next === 'function' ? next(tabs.current) : next;
    setTerminalState(tabs.current);
  }, []);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState(() => singlePane(null));
  const activeId = focusedPane(view).key;
  const layout = paneLayout(view);
  const geometry = useMemo(() => paneGeometry(view.root), [view.root]);
  // A native operation may finish after the user has focused or removed a pane.
  const currentView = useRef(view);
  function updateView(next: PaneView) {
    currentView.current = next;
    setView(next);
  }
  function showView(next: PaneView) {
    updateView(next);
    const key = focusedPane(next).key;
    const tab = tabs.current.find(t => t.key === key);
    if (tab) setSelected(tab.connectionId);
  }
  function setLayout(layout: Layout) {
    showView(changeLayout(currentView.current, layout));
  }
  function selectTab(key: string, slot?: number) {
    if (!tabs.current.some(t => t.key === key)) return;
    const next = selectPane(currentView.current, key, slot);
    if (focusedPane(next).key === key) showView(next);
  }
  function placeOpenedTab(key: string, id: number, allowFocus = true) {
    // An SSH reply belongs to the original pane. If it was replaced or removed
    // while waiting, keep the new tab in the tab bar without taking over a pane.
    const target = leaves(view.root).find(p => p.id === id);
    const now = currentView.current;
    if (!target || !leaves(now.root).includes(target) || (!allowFocus && now.focus === id)) return false;
    const next = selectPane(now, key, id);
    if (now.focus !== id) {
      updateView({ ...next, focus: now.focus });
      return false;
    }
    showView(next);
    return true;
  }
  function focusPane(id: number) {
    const before = currentView.current;
    if (before.focus !== id) showView({ ...before, focus: id });
  }
  function selectServer(id: string) {
    const before = currentView.current;
    const active = focusedPane(before).key;
    const visible = leaves(before.root);
    const items = tabs.current.filter(t => t.connectionId === id);
    // Browsing another host in an empty split must leave that split available.
    const tab = paneLayout(before) === 'single' ? items.find(t => t.key === active) ?? items[0]
      : active && (items.find(t => t.key === active) ?? items.find(t => visible.some(p => p.key === t.key)));
    if (tab) selectTab(tab.key);
    else setSelected(id);
  }
  function hidePane(id: number) {
    const before = currentView.current;
    if (paneLayout(before) !== 'single') {
      showView(removePanes(before, p => p.id === id));
      setUndo({ label: '已移除分屏', before, after: currentView.current });
    }
  }
  const [undo, setUndo] = useState<{ label: string; before: PaneView; after: PaneView; tab?: OpenTerminal }>();
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(undefined), 7000);
    return () => window.clearTimeout(timer);
  }, [undo]);
  async function undoClose() {
    if (!undo) return;
    const { before, after, tab } = undo;
    setUndo(undefined);
    if (tab) {
      const id = tab.connectionId;
      const info = connections.current.get(id);
      if (!info) { report('连接恢复后可从会话列表重新进入'); return; }
      const existing = () => tabs.current.find(t => t.connectionId === id && t.name === tab.name);
      const current = existing();
      if (current) { selectTab(current.key); return; }
      try {
        const grid = estimateGrid?.();
        const result = await desktop.openSession({ connectionId: id, name: tab.name, existingOnly: true, ...grid });
        if (!isCurrentConnection(id, info) || existing() || tabs.current.some(t => t.key === tab.key)) {
          await desktop.closeTerminal(result.terminalId).catch(() => undefined);
          return;
        }
        setTerminals(list => [...list, { ...tab, ...grid, group: groupFor(id, tab.name), parked: false, ended: false, id: result.terminalId, backend: result.backend, restoreError: undefined }]);
      } catch (e) { report(errorMessage(e)); return; }
    }
    // If a later action modified the layout, leave it intact.
    if (currentView.current === after && leaves(before.root).every(p => !p.key || tabs.current.some(t => t.key === p.key))) showView(before);
    else if (!tab) report('分屏已改变，原会话仍保留在标签栏');
  }
  async function closeTabs(closing: OpenTerminal[], automatic = false) {
    if (!closing.length) return;
    const groups = closing.flatMap(({ connectionId, name, group }) => group ? [{ connectionId, name, group }] : []);
    if (groups.length) setUnopened(old => [...old, ...groups]);
    removeTabs(new Set(closing.map(t => t.key)), { preserveUndo: automatic });
    // Closing a tab only releases our attachment, including parked notification routes.
    await Promise.all(closing.map(tab => tab.id && desktop.closeTerminal(tab.id).catch(() => {})));
  }

  async function closeTab(key: string) {
    const tab = tabs.current.find(t => t.key === key);
    if (!tab) return;
    const before = currentView.current;
    const released = closeTabs([tab]);
    if (tab.backend !== 'local' && tab.id) setUndo({ label: '已关闭 ' + (tab.label || tab.name), before, after: currentView.current, tab });
    await released;
  }

  async function closeOthers(key: string) {
    if (!tabs.current.some(t => t.key === key)) return;
    const released = closeTabs(tabs.current.filter(t => t.key !== key));
    showView(singlePane(key));
    await released;
  }

  // Only one deadline per workspace. Output, heartbeats and PTY parking do
  // not reset it. Recheck the live pane tree before acting on a delayed timer.
  const hiddenSince = useRef(new Map<string, number>());
  useEffect(() => {
    let timer: number | undefined;
    function schedule() {
      const visible = visibleTabs(currentView.current, tabs.current, selected);
      const { hidden, expired, delay } = idleTabs(tabs.current, visible, detached, hiddenSince.current, idleMinutes, Date.now());
      hiddenSince.current = hidden;
      if (expired.length) void closeTabs(expired, true);
      if (Number.isFinite(delay)) timer = window.setTimeout(schedule, delay);
    }
    schedule();
    return () => clearTimeout(timer);
  }, [terminals, view.root, selected, detached, idleMinutes]);

  const [unopened, setUnopened] = useState<SessionGroup[]>([]);
  const labels = useRef(new Map<string, SessionLabels>());
  const labelFor = (id: string, name: string) => labels.current.get(id)?.get(name);
  const forgetLabel = (id: string, name: string) => labels.current.get(id)?.set(name);
  const [expandedGroups, setExpandedGroups] = useState<string[]>([]);
  const members = useMemo(() => [...unopened, ...terminals], [terminals, unopened]);
  const groups = useMemo(() => groupNames(members), [members]);
  const collapsedGroups = useMemo(() => groups.filter(name => !expandedGroups.includes(name)), [groups, expandedGroups]);
  const membership = useMemo(() => new Map(members.map(item => [sessionKey(item.connectionId, item.name), item.group])), [members]);
  const groupFor = (id: string, name: string) => membership.get(sessionKey(id, name));
  function toggleGroup(name: string) {
    setExpandedGroups(old => old.includes(name) ? old.filter(group => group !== name) : [...old, name]);
  }
  function assignGroup(id: string, names: string[], group: string) {
    const next = assignSessions(tabs.current, unopened, id, names, group);
    setTerminals(next.tabs);
    setUnopened(next.unopened);
  }
  function editTab(tab: OpenTerminal, label: string, group: string, whole: boolean) {
    const store = labels.current.get(tab.connectionId);
    store?.set(tab.name, label);
    const updated = updateTab(tabs.current, tab.key, label, group, whole);
    setTerminals(store ? updated.map(t => t.name === tab.name && labels.current.get(t.connectionId) === store
      ? { ...t, label: store.get(t.name) } : t) : updated);
    if (whole && tab.group) {
      const next = groupName(group);
      setUnopened(old => old.flatMap(item => item.group !== tab.group ? [item] : next ? [{ ...item, group: next }] : []));
    }
  }
  // Opening or restoring a session transfers its membership to the live tab.
  useEffect(() => {
    if (!unopened.length) return;
    const live = new Set(terminals.map(t => sessionKey(t.connectionId, t.name)));
    const rest = unopened.filter(item => !live.has(sessionKey(item.connectionId, item.name)));
    if (rest.length !== unopened.length) setUnopened(rest);
  }, [terminals, unopened]);
  useEffect(() => {
    const remaining = expandedGroups.filter(name => groups.includes(name));
    if (remaining.length !== expandedGroups.length) setExpandedGroups(remaining);
  }, [groups, expandedGroups]);
  const connections = useRef(new Map<string, ConnectionInfo>());
  const recoveredLists = useRef(new WeakMap<ConnectionInfo, PersistentSession[]>());
  const [sessions, setSessions] = useState<PersistentSession[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const refreshId = useRef(0);
  const selectedInfo = servers.find(s => s.input.connectionId === selected)?.info;
  const listings = useRef(new WeakMap<ConnectionInfo, { at: number; pending: boolean; recheck: boolean }>());
  const exitChecks = useRef(new Map<ConnectionInfo, number>());
  const [initialized, setInitialized] = useState(false);
  const state = useRef({ servers, selected, activeId, undo }); state.current = { servers, selected, activeId, undo };
  const jobs = useRef(new Map<string, RecoveryJob>());
  const mounted = useRef(false);
  const isCurrentConnection = useCallback((id: string, info: ConnectionInfo) =>
    mounted.current && connections.current.get(id) === info, []);

  // The same server ID can reconnect while an old list request is in flight.
  // Only publish a result for the exact connection that made the request.
  const setSessionError = useCallback((info: ConnectionInfo, error?: string, stage = '读取会话') => {
    const server = state.current.servers.find(s => s.info === info);
    const recoveredAt = stage && server && isCurrentConnection(server.input.connectionId, info) &&
      connectionLog.record(server.input, stage, error) ? Date.now() : undefined;
    setServers(current => current.some(s => s.info === info && s.error !== error)
      ? current.map(s => s.info === info ? { ...s, error, recoveredAt } : s) : current);
  }, []);

  function cancelExitCheck(info: ConnectionInfo) {
    clearTimeout(exitChecks.current.get(info));
    exitChecks.current.delete(info);
  }

  // Only reconcile attachments that were already inactive when the request
  // started. SSH can acknowledge a new PTY before tmux has created its session.
  const readSessions = useCallback(async (info: ConnectionInfo, passive = false) => {
    const id = info.connectionId;
    cancelExitCheck(info);
    const request = { at: Date.now(), pending: true, recheck: false };
    listings.current.set(info, request);
    const server = state.current.servers.find(s => s.input.connectionId === id);
    const closed = state.current.undo?.tab;
    const candidates = new Map<string, OpenTerminal>();
    if (server && !server.input.local && info.backend !== 'none' && info.backend !== 'local') {
      for (const tab of tabs.current) if (tab.connectionId === id && inactive(tab)) candidates.set(tab.key, tab);
    }
    try {
      const items = await desktop.listSessions(connectionHandle(id, info.instanceId), passive);
      if (!isCurrentConnection(id, info) || listings.current.get(info) !== request) return items;
      if (state.current.selected === id) setSessions(items);
      const store = labels.current.get(id);
      if (store) store.reconcile(items, new Set(tabs.current.filter(t =>
        labels.current.get(t.connectionId) === store && !inactive(t)).map(t => t.name)));
      if (candidates.size || closed?.connectionId === id) {
        const live = indexSessions(items);
        // A reused name must not let Undo target the replacement session.
        // A newer close action may already own the undo button.
        if (closed?.connectionId === id && !live.has(closed.name)) {
          setUndo(current => current?.tab === closed ? undefined : current);
        }
        const missing = tabs.current.filter(tab => {
          const before = candidates.get(tab.key);
          return before && tab.connectionId === id && before.id === tab.id && before.name === tab.name &&
            inactive(tab) && !live.has(tab.name);
        });
        if (missing.length) {
          removeTabs(new Set(missing.map(t => t.key)), { preserveUndo: true });
          for (const tab of missing) if (tab.id) void desktop.closeTerminal(tab.id).catch(() => {});
        }
      }
      return items;
    } finally {
      request.pending = false;
      if (request.recheck && listings.current.get(info) === request && isCurrentConnection(id, info)) scheduleExitCheck(info);
    }
  }, []);

  // Batch exits on one host. An exit during a list needs one newer snapshot.
  function scheduleExitCheck(info: ConnectionInfo) {
    if (exitChecks.current.has(info)) return;
    const current = listings.current.get(info);
    if (current?.pending) { current.recheck = true; return; }
    exitChecks.current.set(info, window.setTimeout(() => {
      exitChecks.current.delete(info);
      if (!isCurrentConnection(info.connectionId, info) ||
          !tabs.current.some(t => t.connectionId === info.connectionId && t.ended)) return;
      void readSessions(info, true).catch(() => {});
    }, 150));
  }

  // Sleeping tabs no longer have a PTY to emit exit. Use the existing SSH
  // heartbeat as a clock, only while visible and only for affected hosts.
  function checkDormant(id: string, interval: number) {
    const info = connections.current.get(id);
    if (document.hidden || !info || info.backend === 'none' || info.backend === 'local' || exitChecks.current.has(info)) return;
    const last = listings.current.get(info);
    if (last && (last.pending || Date.now() - last.at < interval)) return;
    if (tabs.current.some(t => t.connectionId === id && !t.local && inactive(t) && (t.id || t.restoreError))) {
      void readSessions(info, true).catch(() => {});
    }
  }

  const refresh = useCallback(async () => {
    if (!selected || !selectedInfo || state.current.selected !== selected || !isCurrentConnection(selected, selectedInfo)) return;
    const id = ++refreshId.current;
    const current = () => id === refreshId.current && state.current.selected === selected && isCurrentConnection(selected, selectedInfo);
    setRefreshing(true);
    try {
      await readSessions(selectedInfo);
      if (current()) setSessionError(selectedInfo);
    } catch (error) { if (current()) setSessionError(selectedInfo, errorMessage(error)); }
    finally { if (current()) setRefreshing(false); }
  }, [selected, selectedInfo, readSessions, isCurrentConnection, setSessionError]);

  useEffect(() => {
    const snapshot = selectedInfo && recoveredLists.current.get(selectedInfo);
    if (selectedInfo) recoveredLists.current.delete(selectedInfo);
    setRefreshing(false);
    setSessions(snapshot ?? []);
    if (!snapshot) void refresh();
  }, [selectedInfo, refresh]);

  function cancelRecovery(id: string) {
    const job = jobs.current.get(id);
    if (job) { job.cancel(); jobs.current.delete(id); }
    const info = connections.current.get(id);
    if (info) cancelExitCheck(info);
    connections.current.delete(id);
    invalidateDirectories(id);
    setLatency(id);
  }

  async function attach(input: ConnectInput, info: ConnectionInfo, targets: OpenTerminal[], sessions: PersistentSession[]) {
    const grid = estimateGrid?.();
    const current = (tab: SavedTab) => isCurrentConnection(input.connectionId, info) &&
      tabs.current.some(t => t.key === tab.key && (!t.id ||
        (t.ended && targets.some(target => target.key === t.key && target.id === t.id))));
    await restoreTabs(desktop, targets, {
      sessions, grid, active: () => state.current.activeId, current,
      opened: (tab, result) => {
        const previous = tabs.current.find(t => t.key === tab.key);
        setTerminals(items => items.map(t => t.key === tab.key
          ? { ...t, ...grid, id: result.terminalId, parked: false, ended: false, name: result.sessionName,
            label: labelFor(input.connectionId, result.sessionName) ?? t.label, backend: result.backend, local: input.local, restoreError: undefined } : t));
        if (previous?.ended && previous.id !== result.terminalId) void desktop.closeTerminal(previous.id).catch(() => {});
      },
      failed: (tab, error) => {
        connectionLog.record(input, '恢复标签', error);
        setTerminals(items => items.map(t => t.key === tab.key ? { ...t, restoreError: error } : t));
      },
    });
  }

  async function retryTab(tab: OpenTerminal) {
    const server = state.current.servers.find(s => s.input.connectionId === tab.connectionId);
    if (!server?.info || !tabs.current.some(t => t.key === tab.key && t.id === tab.id && t.restoreError)) return;
    const { input, info } = server;
    setTerminals(items => items.map(t => t.key === tab.key ? { ...t, restoreError: undefined } : t));
    if (tab.parked) return; // Visibility effect retries an exact, existing-only attach.
    try {
      const sessions = await readSessions(info);
      setSessionError(info);
      await attach(input, info, [tab], sessions);
    } catch (error) {
      if (connections.current.get(tab.connectionId) === info) {
        connectionLog.record(input, '读取会话', errorMessage(error));
        setTerminals(items => items.map(t => t.key === tab.key ? { ...t, restoreError: errorMessage(error) } : t));
      }
    }
  }

  const resuming = useRef(new Set<string>());
  async function resume(tab: OpenTerminal) {
    const info = connections.current.get(tab.connectionId);
    if (!info || resuming.current.has(tab.id)) return;
    resuming.current.add(tab.id);
    const current = () => isCurrentConnection(tab.connectionId, info)
      && tabs.current.some(t => t.key === tab.key && t.id === tab.id && t.parked);
    try {
      const grid = estimateGrid?.();
      const result = await desktop.openSession({ connectionId: tab.connectionId, name: tab.name, existingOnly: true, ...grid });
      if (!current()) {
        await desktop.closeTerminal(result.terminalId).catch(() => {});
        return;
      }
      setTerminals(items => items.map(t => t.id === tab.id
        ? { ...t, ...grid, id: result.terminalId, name: result.sessionName, backend: result.backend, parked: false, restoreError: undefined } : t));
      // Retire the old notification route only after the new PTY exists.
      void desktop.closeTerminal(tab.id).catch(() => {});
    } catch (error) {
      if (current()) setTerminals(items => items.map(t => t.id === tab.id ? { ...t, restoreError: errorMessage(error) } : t));
    } finally { resuming.current.delete(tab.id); }
  }

  const background = useRef(new Set<string>());
  const revision = useRef(0);
  useEffect(() => {
    const shown = visibleTabs(view, terminals, selected);
    const next = new Set<string>();
    for (const tab of terminals) {
      if (!tab.id || tab.ended || tab.local || (tab.backend !== 'tmux' && tab.backend !== 'screen')) continue;
      const hidden = !shown.has(tab.key) && !detached?.has(tab.key);
      if (tab.parked) {
        if (!hidden && !tab.restoreError) void resume(tab);
        continue;
      }
      if (hidden) next.add(tab.id);
      if (background.current.has(tab.id) !== hidden) {
        void desktop.setTerminalBackground(tab.id, hidden, ++revision.current)
          .catch(error => report('同步标签可见性失败 · ' + errorMessage(error)));
      }
    }
    background.current = next;
  }, [terminals, view, selected, detached]);

  // Two aliases or manual logins can lead to the same verified route.
  // Only the first live login owns its listeners. Otherwise a second
  // restore would repeatedly try to bind the same port and revive stops.
  function forwardingConnection(info: ConnectionInfo) {
    if (info.serverIdentity) {
      for (const current of connections.current.values()) {
        if (current.serverIdentity === info.serverIdentity) return current;
      }
    }
    return info;
  }

  function registerConnection(input: ConnectInput, info: ConnectionInfo) {
    const id = input.connectionId;
    connections.current.set(id, info);
    if (info.backend !== 'none' && info.backend !== 'local') {
      const key = labelKey(input, info);
      const store = [...labels.current.values()].find(s => s.key === key) ?? new SessionLabels(key, report);
      const previous = labels.current.get(id);
      labels.current.set(id, store);
      // Import labels saved by versions which only kept them on open tabs.
      if (!previous) for (const tab of tabs.current) {
        if (tab.connectionId === id && tab.label && !store.get(tab.name)) store.set(tab.name, tab.label);
      }
      if (previous && previous !== store) {
        setTerminals(items => items.map(t => t.connectionId === id ? { ...t, label: store.get(t.name) } : t));
      }
    }
    if (input.local || !info.serverIdentity || forwardingConnection(info) !== info) return;
    const current = () => isCurrentConnection(input.connectionId, info);
    void portForwardStore.restore(info, () => !current())
      .catch(error => { if (current()) report('端口转发恢复失败：' + errorMessage(error)); });
  }

  function reconnect(input: ConnectInput) {
    if (input.local) return;
    if (connections.current.has(input.connectionId)) cancelRecovery(input.connectionId);
    recover(input);
  }

  function recover(input: ConnectInput) {
    const id = input.connectionId;
    const existing = jobs.current.get(id);
    if (existing) { existing.retryNow(); return; }
    if (connections.current.has(id)) return;
    cancelRecovery(id);
    const job = new RecoveryJob();
    jobs.current.set(id, job);
    let attempt = 0;
    setTerminals(items => items.map(t => t.connectionId === id ? { ...t, id: '', parked: false, ended: false, restoreError: undefined } : t));
    setServers(current => current.map(s => s.input.connectionId === id ? { ...s, info: null } : s));
    const run = async () => {
      if (job.cancelled) return;
      const updateStatus = (status: string, error?: string) =>
        setServers(current => current.map(s => s.input.connectionId === id ? { ...s, status, error } : s));
      const prefix = attempt ? `第 ${attempt + 1} 次重连` : '正在恢复';
      updateStatus(prefix + '…');
      let progress: ConnectionProgress | undefined;
      const unsubscribe = desktop.onConnectionProgress(next => {
        if (job.cancelled || next.connectionId !== id || !isNextStage(progress, next)) return;
        progress = next;
        updateStatus(prefix + ' · ' + connectionStage(next));
      });
      let info: ConnectionInfo;
      try {
        // A bridge may reuse its metadata object when reconnecting to the
        // same host. Always give a successful connection a fresh identity.
        info = { ...await desktop.connect(input) };
      } catch (error) {
        if (job.cancelled) return;
        const reason = errorMessage(error);
        connectionLog.record(input, connectionStage(progress), reason);
        if (requiresManualRetry(reason)) {
          updateStatus('恢复已暂停，请手动重试', reason);
          jobs.current.delete(id);
          return;
        }
        const delay = reconnectDelay(attempt++);
        updateStatus(`${delay / 1000} 秒后重连`, reason);
        job.schedule(delay, run);
        return;
      } finally { unsubscribe(); }
      if (job.cancelled) return;
      updateStatus('正在读取会话…');
      registerConnection(input, info);
      let sessions: PersistentSession[] = [];
      let listError = '';
      try { sessions = await readSessions(info); }
      catch (error) { listError = '读取会话失败 · ' + errorMessage(error); }
      if (job.cancelled) return;
      // The selected sidebar can use the reply immediately. Other servers
      // should get a fresh listing when the user eventually switches to them.
      const recoveredAt = connectionLog.record(input, listError ? '读取会话' : '已连接', listError || undefined)
        ? Date.now() : undefined;
      if (state.current.selected === id) recoveredLists.current.set(info, sessions);
      setServers(current => current.map(s => s.input.connectionId === id
        ? { input, info, status: '已连接', recoveredAt, error: listError || undefined } : s));
      if (listError) {
        setTerminals(items => items.map(t => t.connectionId === id && !t.id ? { ...t, restoreError: listError } : t));
      } else {
        await attach(input, info, tabs.current.filter(t => t.connectionId === id && !t.id), sessions);
      }
      if (!job.cancelled) jobs.current.delete(id);
    };
    void run();
  }

  useEffect(() => {
    mounted.current = true;
    let saved = null;
    try { saved = readWorkspace(localStorage.getItem(workspaceKey)); } catch { /* Storage can be disabled. */ }
    if (saved) {
      for (const [from, into] of saved.mergedIds) {
        try { portForwardStore.mergeSaved(from, into); }
        catch (error) { report('合并端口转发规则失败 · ' + errorMessage(error)); }
      }
      const restoredServers = saved.servers.map(input => ({ input, info: null, status: '等待恢复…' }));
      const restoredTabs = saved.tabs.map(tab => ({ ...tab, id: '', backend: 'none' }));
      state.current = { servers: restoredServers, selected: saved.selected, activeId: saved.active, undo: undefined };
      setServers(restoredServers); setTerminals(restoredTabs);
      setSelected(saved.selected);
      updateView(saved.view);
      setUnopened(saved.unopened ?? []);
      setExpandedGroups(groupNames([...saved.tabs, ...(saved.unopened ?? [])]).filter(name => !saved.collapsedGroups.includes(name)));
      // Defer until credential listeners are installed, including StrictMode's second mount.
      const snapshot = saved;
      queueMicrotask(() => { if (mounted.current) snapshot.servers.forEach(input => recover(input)); });
    }
    setInitialized(true);
    const off = desktop.onTerminalEvent(event => {
      if (event.type === 'resource-error') {
        const server = state.current.servers.find(s => s.input.connectionId === event.connectionId);
        if (server) connectionLog.record(server.input, '资源采样', event.message);
        return;
      }
      if (event.type === 'parked') {
        setTerminals(items => items.map(t => t.id === event.terminalId && !t.ended ? { ...t, parked: true } : t));
        return;
      }
      if (event.type === 'exit') {
        // Detaching a client also exits its PTY. Keep its output readable
        // unless the server confirms the persistent session is gone.
        const tab = event.terminalId && tabs.current.find(t => t.id === event.terminalId);
        if (tab && !tab.ended) {
          setTerminals(items => items.map(t => t.id === event.terminalId
            ? { ...t, ended: true, restoreError: '终端已退出，可尝试重新进入原会话。' } : t));
          const info = connections.current.get(tab.connectionId);
          if (info && (!tab.local || state.current.selected === tab.connectionId)) scheduleExitCheck(info);
        }
        return;
      }
      if (event.type === 'latency') {
        setLatency(event.connectionId, event.latencyMs);
        checkDormant(event.connectionId, 60_000);
        return;
      }
      if (event.type !== 'disconnected') return;
      if (!connections.current.has(event.connectionId) && !jobs.current.has(event.connectionId)) return;
      cancelRecovery(event.connectionId);
      const server = state.current.servers.find(s => s.input.connectionId === event.connectionId);
      if (server) {
        connectionLog.record(server.input, '终端连接', '连接已中断');
        recover(server.input);
      }
    });
    const onVisible = () => {
      if (!document.hidden) connections.current.forEach((_, id) => checkDormant(id, 5000));
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mounted.current = false; off();
      document.removeEventListener('visibilitychange', onVisible);
      exitChecks.current.forEach(timer => clearTimeout(timer)); exitChecks.current.clear();
      jobs.current.forEach(job => job.cancel()); jobs.current.clear();
      connections.current.forEach((_, id) => { invalidateDirectories(id); setLatency(id); }); connections.current.clear();
    };
  }, []);

  useEffect(() => {
    // Runs for the entire workspace, including while a file/forward page is open.
    // Retry failed listeners independently; a busy port must not reconnect SSH.
    let cancelled = false;
    let pending = false;
    const sync = async () => {
      if (pending) return;
      pending = true;
      try {
        for (const server of state.current.servers) {
          if (cancelled) return;
          const id = server.input.connectionId;
          if (!server.info?.serverIdentity || server.input.local || jobs.current.has(id)) continue;
          const info = server.info;
          if (forwardingConnection(info) !== info) continue;
          try { await portForwardStore.restore(info, () => cancelled || !isCurrentConnection(id, info)); }
          catch (error) { if (!cancelled) report(`端口转发恢复失败：${errorMessage(error)}`); }
        }
      } finally { pending = false; }
    };
    void sync();
    const timer = window.setInterval(() => void sync(), 5000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!initialized) return;
    try { localStorage.setItem(workspaceKey, JSON.stringify({ servers: servers.map(s => safeConnection(s.input)),
      tabs: terminals.map(savedTab), selected, active: activeId, layout, view,
      unopened, expandedGroups, collapsedGroups })); }
    catch { report('工作区保存失败：本地存储不可用。'); }
  }, [servers, terminals, selected, view, unopened, expandedGroups, collapsedGroups, initialized]);

  function addServer(input: ConnectInput, info: ConnectionInfo, select: boolean) {
    registerConnection(input, info);
    setServers(current => [...current, { input: safeConnection(input), info, status: '已连接' }]);
    setSelected(previous => select ? input.connectionId : previous ?? input.connectionId);
  }
  function removeTabs(keys: Set<string>, { disconnected, preserveUndo }: { disconnected?: string; preserveUndo?: boolean } = {}) {
    if (!preserveUndo) setUndo(undefined);
    const before = currentView.current;
    const ordered = groupTabs(tabs.current).flatMap(section => section.items);
    const active = focusedPane(before).key;
    const previous = ordered.find(t => t.key === active);
    setTerminals(items => items.filter(t => !keys.has(t.key)));
    let next = removePanes(before, p => p.key !== null && keys.has(p.key));
    // Only single-tab mode automatically switches to a neighbouring tab.
    if (previous && keys.has(previous.key) && paneLayout(before) === 'single') {
      const index = ordered.indexOf(previous);
      const neighbour = ordered.slice(index + 1).find(t => !keys.has(t.key))
        ?? ordered.slice(0, index).reverse().find(t => !keys.has(t.key));
      if (neighbour) next = selectPane(next, neighbour.key);
    }
    updateView(next);
    if (state.current.selected === disconnected ||
        (previous && keys.has(previous.key) && state.current.selected === previous.connectionId)) {
      const key = focusedPane(next).key;
      const focused = tabs.current.find(t => t.key === key);
      if (focused) setSelected(focused.connectionId);
      else if (disconnected) setSelected(state.current.servers.find(s => s.input.connectionId !== disconnected)?.input.connectionId ?? null);
    }
  }
  async function removeServer(id: string) {
    cancelRecovery(id);
    labels.current.delete(id);
    setUnopened(old => old.filter(item => item.connectionId !== id));
    setServers(current => current.filter(s => s.input.connectionId !== id));
    removeTabs(new Set(tabs.current.filter(t => t.connectionId === id).map(t => t.key)), { disconnected: id });
    await desktop.disconnect(id);
  }
  function applyPreset(plan: ReturnType<typeof mergePreset>) {
    setTerminals(plan.all);
    setUnopened(old => {
      const merged = new Map([...old, ...plan.unopened].map(item => [sessionKey(item.connectionId, item.name), item]));
      for (const tab of plan.all) merged.delete(sessionKey(tab.connectionId, tab.name));
      return [...merged.values()];
    });
    setExpandedGroups(old => [...old.filter(name => !plan.restoredGroups.includes(name)),
      ...plan.restoredGroups.filter(name => !plan.collapsedGroups.includes(name))]);
    setSelected(plan.selected);
    updateView(plan.view);
    if (plan.fresh.length) {
      setServers(old => [...old, ...plan.fresh.map(input => ({ input, info: null, status: '等待恢复…' }))]);
      plan.fresh.forEach(recover);
    }
    for (const { input, info } of servers) {
      if (!info) {
        if (plan.reconnect.has(input.connectionId)) recover(input);
        continue;
      }
      const batch = plan.missing.filter(t => t.connectionId === input.connectionId);
      if (!batch.length) continue;
      void readSessions(info).then(list => attach(input, info, batch, list)).catch(error => {
        if (!isCurrentConnection(input.connectionId, info)) return;
        setTerminals(items => items.map(t => !t.id && batch.some(b => b.key === t.key) ? { ...t, restoreError: errorMessage(error) } : t));
      });
    }
  }
  return { undo, undoClose, closeTab, closeOthers, reconnect, forwardingConnection, view, showView, applyPreset, servers, terminals, setTerminals, selected, selectServer, activeId, selectTab, layout, setLayout, geometry, panes: geometry.boxes, focusedId: view.focus, focusPane, hidePane, removeTabs, placeOpenedTab,
    members, groups, unopened, collapsedGroups, groupFor, labelFor, forgetLabel, toggleGroup, assignGroup, editTab, sessions, refreshing, refresh, readSessions, isCurrentConnection, setSessionError, addServer, removeServer, recover, retryTab };
}
