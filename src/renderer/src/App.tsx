import { PaneDividers } from './PaneDividers';
import { hostOrigin } from './button-effects';
import { haptic } from './feedback';
import { useThemeChange } from './Appearance';
import { useSessionOrder } from './session-order';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import { WorkspaceIsland } from './LiveIsland';
import { PendingConnections, usePendingConnections } from './PendingConnections';
import { ConnectionsPage } from './ConnectionsPage';
import { CredentialPrompt } from './CredentialPrompt';
import { dropPane, type PaneBox } from './panes';
import { SessionList, SessionSwitcher, WorkspaceStart } from './SessionSwitcher';
import { Dialog, TerminalTools } from './TerminalTools';
import { groupName, groupTabs, serverKey, newSessionName, sessionNamePlan, tabDescription, tabLabel } from './workspace';
import { ConversationGroups, GroupPicker, TabEditor, GroupButton } from './TabEditor';
import { useUpdates } from './Updates';
import { TerminalTab } from './TerminalTab';
import { ActivityIcon, ActivityPanel } from './ActivityPanel';
import { useActivity } from './use-activity';
import { activityKey, activityLabel, liveWait } from './activity';
import { guideAction, mobile, practicing } from './guide/events';
import { RemotePathInput } from './RemotePathInput';
import { sessionDirectory } from './path-completion';
import { homePath } from './directory-requests';
import { deferred } from './Deferred';
import type { StudioPage } from './WorkspaceStudio';
import { connectionHandle } from './connection-handle';
import { transferHandle } from './transfers';
import type { FileLocation } from './FileBrowser';
import { FilePage } from './FilePage';
import { TransferButton, TransferCenter, transferServer, useTransfers } from './TransferCenter';
import { absoluteRemote, joinRemote, parentRemote, workingDirectory } from './remote-paths';
import { canPreview } from './file-preview';
import { flushSync } from 'react-dom';
import { desktop } from './desktop-api';
import { useWorkspace, type OpenTerminal } from './use-workspace';
import { useTerminalSettings } from './use-terminal-settings';
import { estimateTerminalGrid } from './terminal-layout';
import { Fragment, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { ArrowLeftRight, ArrowUpRight, Ellipsis, LayoutGrid, Maximize, Minimize, PanelLeft, Pencil, Search, Plus, X } from 'lucide-react';
import type { ConnectInput, ConnectionInfo } from '../../shared/contracts';
import { errorMessage } from './error-message';
import { Latency } from './LatencyIndicator';
import { openTerminalFiles, quotePaths } from './terminal-attachments';
import { prepareTerminal, TerminalPane } from './TerminalPane';

const Log = deferred(() => import('./ConnectionLog').then(m => m.ConnectionLog));
const Studio = deferred(() => import('./WorkspaceStudio').then(m => m.WorkspaceStudio));
const Monitor = deferred(() => import('./ResourceMonitor').then(m => m.ResourceMonitor));
const Forwards = deferred(() => import('./PortForwards').then(m => m.PortForwards));
const splitAxis = () => window.innerWidth < 720 ? 'rows' : 'columns';

function paneStyle({ x, y, width, height }: PaneBox) {
  return { left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` };
}

export function App({ onGuide, coveredByPractice = false, sampleDownload }: {
  onGuide?: () => void; coveredByPractice?: boolean; sampleDownload?: string;
} = {}) {
  const changeTheme = useThemeChange();
  const [logs, showLogs] = useState(false);
  const swipe = useRef<{ x: number; y: number; at: number }>(undefined);
  const [detached, setDetached] = useState<Set<string>>(new Set());
  const detaching = useRef(new Set<string>());
  useEffect(() => {
    if (import.meta.env.MODE === 'android' || practicing) return;
    return window.runtime.EventsOn('terminal:docked', (key: string) => {
      setDetached(current => { const next = new Set(current); next.delete(key); return next; });
      selectTab(key);
    });
  }, []);
  async function detach(item: OpenTerminal) {
    if (import.meta.env.MODE === 'android' || practicing || detaching.current.has(item.key) || item.parked || !item.id) return;
    detaching.current.add(item.key);
    setDetached(current => new Set(current).add(item.key));
    try { await (await import('./native-runtime')).detachTerminal(JSON.stringify({ ...item, server: serverLabel(item.connectionId), scope: copyScope(item.connectionId), fontSize, lowLatency, renderer, wallpaperShade, predictionEnabled: predictionAllowed(item) })); }
    catch (error) { setDetached(current => { const next = new Set(current); next.delete(item.key); return next; }); setMessage(errorMessage(error)); }
    finally { detaching.current.delete(item.key); }
  }
  const opening = useRef(new Set<string>());

  const [forwardServer, setForwardServer] = useState<{ info: ConnectionInfo; name: string } | null>(null);
  const [fileServer, setFileServer] = useState<FileLocation | null>(null);
  const [transfersOpen, setTransfersOpen] = useState(false);
  const [monitorId, setMonitorId] = useState<string>();
  const showTransfers = () => setTransfersOpen(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [studio, showStudio] = useState<StudioPage>();
  const [zen, setZen] = useState(false);
  const pinch = useRef(0);
  const [organizing, setOrganizing] = useState<ConnectionInfo>();
  const [newGroup, setNewGroup] = useState('');
  const [creating, setCreating] = useState<{ slot: number; checking?: boolean }>();
  const [switching, setSwitching] = useState<{ slot?: number }>();
  const { idleMinutes, setIdleMinutes, fontSize, setFontSize, renderer, setRenderer, lowLatency, setLowLatency,
    wallpaperShade, setWallpaperShade, predictionMode, changePredictionMode } = useTerminalSettings();
  const stackRef = useRef<HTMLDivElement>(null);
  const estimateGrid = useCallback(() => estimateTerminalGrid(stackRef.current), []);
  const [notice, setMessage] = useState('');
  const { undo, undoClose, closeTab, closeOthers, reconnect, forwardingConnection, servers, terminals, setTerminals, selected, selectServer: chooseServer, activeId, selectTab,
    view, showView, applyPreset, layout, setLayout, geometry, panes, focusedId, focusPane, hidePane, removeTabs, placeOpenedTab,
    sessions, refreshing, refresh, readSessions, isCurrentConnection, setSessionError, retryTab, members, groups, unopened, groupFor, labelFor, forgetLabel, toggleGroup, editTab, assignGroup, collapsedGroups, addServer, removeServer, recover } = useWorkspace(setMessage, estimateGrid, detached, idleMinutes);
  const queue = useTransfers(servers);
  const initialDownload = useRef(sampleDownload);
  useEffect(() => {
    if (!practicing || !initialDownload.current || !servers[0]?.info) return;
    queue.download(transferServer(servers[0]), [{ path: initialDownload.current, isDir: false }]);
    initialDownload.current = undefined;
  }, [servers, queue]);
  const [editingTab, setEditingTab] = useState<string>();
  const editing = terminals.find(tab => tab.key === editingTab);
  const updates = useUpdates(focusTerminal, practicing || coveredByPractice);
  const closeEditor = () => { setEditingTab(undefined); focusTerminal(); };
  function copyScope(id: string) {
    const server = servers.find(s => s.input.connectionId === id);
    if (server?.info?.serverIdentity) return JSON.stringify([id, server.info.serverIdentity]);
    return server ? JSON.stringify([id, server.info?.host ?? server.input.host, server.input.port, server.input.username]) : '';
  }
  function predictionAllowed(item: OpenTerminal) {
    return import.meta.env.MODE !== 'android' && predictionMode === 'auto' && servers.some(s => s.input.connectionId === item.connectionId && !s.input.local && s.info !== null);
  }
  useEffect(() => {
    if (import.meta.env.MODE === 'android' || practicing) return;
    detached.forEach(key => {
      const item = terminals.find(t => t.key === key);
      void import('./native-runtime').then(api => api.syncDetached(JSON.stringify(item ? { ...item, server: serverLabel(item.connectionId), scope: copyScope(item.connectionId), fontSize, lowLatency, renderer, wallpaperShade, predictionEnabled: predictionAllowed(item) } : { key, closed: true }))).catch(error => setMessage(errorMessage(error)));
    });
  }, [terminals, detached, servers, predictionMode, fontSize, lowLatency, renderer, wallpaperShade]);
  const server = servers.find(s => s.input.connectionId === selected);
  const connected = server?.info ?? null;
  const message = server?.error || notice;
  const tabsRef = useRef(terminals);
  tabsRef.current = terminals;
  const active = terminals.find(t => t.key === activeId && t.connectionId === selected);
  const activeKeyRef = useRef(active?.key);
  activeKeyRef.current = active?.key;
  // Remember tab keys, not PTY IDs. A parked tab gets a new PTY on resume.
  const recent = useRef<string[]>([]);
  useEffect(() => {
    const open = new Set(terminals.filter(t => !detached.has(t.key)).map(t => t.key));
    const keys = recent.current.filter(key => open.has(key) && key !== active?.key);
    if (active && open.has(active.key)) keys.unshift(active.key);
    recent.current = keys;
  }, [active?.key, terminals, detached]);
  const [toolsShown, setToolsShown] = useState(false);
  const [showConnections, setShowConnections] = useState(false);
  const activity = useActivity(servers, terminals, showConnections || fileServer || forwardServer || (active && detached.has(active.key)) ? undefined : active?.id,
    (item, target) => {
      setFileServer(null); setForwardServer(null); setShowConnections(false);
      if (target === undefined || detached.has(item.key)) activate(item);
      else { showView(dropPane(view, item.key, target, splitAxis())); focusTerminal(); }
      if (item.restoreError) void retryTab(item);
    }, setMessage, (connectionId, name) => void open(name, false, focusedId, connectionId));
  const grouping = { collapsed: collapsedGroups, toggle: toggleGroup };
  const openByName = new Map(terminals.filter(t => t.connectionId === selected).map(t => [t.name, t]));
  const order = useSessionOrder(server?.input, sessions, setMessage);
  const conversations = order.sorted.map(session => {
    const tab = openByName.get(session.name);
    return { ...session, group: selected ? groupFor(selected, session.name) : undefined,
      label: tab?.label ?? (selected ? labelFor(selected, session.name) : undefined),
      waiting: !!tab && liveWait(activity.signals[activityKey(tab)]) };
  });
  const [busy, setBusy] = useState(false);
  const directoryRequest = useRef(0);
  const [readingDirectory, setReadingDirectory] = useState(false);
  function editDirectory(value: string) {
    directoryRequest.current++; setReadingDirectory(false); setCwd(value);
  }
  const [editedName, setEditedName] = useState<string>();
  const nameInput = useRef<HTMLInputElement>(null);
  const [cwd, setCwd] = useState('~');
  useEffect(() => { editDirectory('~'); }, [selected, connected]);
  const isAndroid = mobile;
  const selectedRef = useRef(selected); selectedRef.current = selected;

  const connections = usePendingConnections(setMessage);
  async function connect(input: ConnectInput) {
    const fly = hostOrigin();
    const key = serverKey(input);
    const existing = servers.find(item => serverKey(item.input) === key);
    if (existing) {
      connections.stayHere();
      selectServer(existing.input.connectionId); fly?.();
      setShowConnections(false);
      if (!existing.info) recover(existing.input);
      focusTerminal();
      return;
    }
    // Keep the connection center open if a background host finishes first.
    setShowConnections(true);
    const result = await connections.start(input);
    if (!result) return;
    const { info, select } = result;
    addServer(input, info, select);
    if (!select) return;
    guideAction('connected');
    setShowConnections(false); fly?.();
    try {
      const { connectionId } = input;
      if (!input.local) {
        setMessage(info.backend === 'none' ? '已连接，但 Linux 服务器未安装 tmux/screen。' : '');
        return;
      }
      if (info.backend === 'none') { setMessage('本机未安装 tmux / screen，请安装后重新连接。'); return; }
      const grid = estimateGrid();
      prepareTerminal();
      const opened = await desktop.openSession({ connectionId, name: 'nohop-work', cols: grid?.cols, rows: grid?.rows });
      if (!isCurrentConnection(connectionId, info)) {
        await desktop.closeTerminal(opened.terminalId).catch(() => undefined);
        return;
      }
      const item = { key: crypto.randomUUID(), connectionId, local: true, cwd: '', id: opened.terminalId, name: opened.sessionName,
        label: labelFor(connectionId, opened.sessionName), backend: opened.backend, cols: grid?.cols, rows: grid?.rows };
      setTerminals(current => [...current, item]);
      if (selectedRef.current === connectionId || selectedRef.current === selected) placeOpenedTab(item.key, focusedId);
      setMessage('');
      await readSessions(info);
    } catch (error) { setSessionError(info, errorMessage(error)); }
  }

  function connectLocal() {
    return connect({ connectionId: crypto.randomUUID(), local: true, alias: '本机', host: '本机', port: 22, username: '', authMethod: 'auto' });
  }

  const plan = creating && editedName === undefined ? sessionNamePlan(sessions, openByName.values()) : undefined;
  const checkingName = !!plan && (creating?.checking || refreshing);
  const resumeName = !checkingName && plan?.resume?.name;
  const newName = editedName ?? plan?.name ?? '';
  useEffect(() => {
    if (plan && nameInput.current === document.activeElement) nameInput.current?.select();
  }, [plan?.name]);
  const proposed = newSessionName(newName, connected?.backend);
  const sessionExists = creating && (sessions.some(s => s.name === proposed.name)
    || terminals.some(t => t.connectionId === selected && t.name === proposed.name && !t.restoreError));
  const canCreate = !!connected && connected.backend !== 'none' && !busy;
  function focusTerminal() {
    requestAnimationFrame(() => {
      if (document.querySelector('dialog[open], .modal-backdrop, .connection-overlay')) return;
      const pane = stackRef.current?.querySelector('.terminal-pane.focused');
      if (!isAndroid && window.matchMedia('(pointer: fine)').matches) {
        pane?.querySelector<HTMLInputElement>('.pane-chooser input')?.focus({ preventScroll: true });
      }
      pane?.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')?.focus({ preventScroll: true });
    });
  }
  function selectServer(id: string) {
    chooseServer(id);
    setMessage('');
  }
  function activate(item: OpenTerminal, slot?: number) {
    setSidebarOpen(false);
    if (detached.has(item.key)) { void detach(item); return; }
    selectTab(item.key, slot);
    focusTerminal();
  }
  function toggleZen() {
    setZen(old => !old); focusTerminal();
  }
  function openStudio(page: StudioPage) {
    setSidebarOpen(false);
    stackRef.current?.querySelector<HTMLTextAreaElement>('.focused textarea')?.blur();
    showStudio(page);
  }
  function dismissStudio() {
    showStudio(undefined); focusTerminal();
  }
  function touchDistance(e: React.TouchEvent) {
    const a = e.touches[0], b = e.touches[1];
    return e.touches.length === 2 ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
  }
  useEffect(() => { if (!terminals.length) setZen(false); }, [terminals.length]);
  function startSession(directory?: string, slot = focusedId) {
    if (!canCreate) return;
    if (connected) setSessionError(connected, undefined, '');
    const initial = typeof directory === 'string' ? directory : '';
    setFileServer(null);
    editDirectory(initial || active?.cwd || '~');
    if (!initial && active?.id && !active.ended && !active.parked && active.backend === 'tmux') {
      const request = directoryRequest.current;
      setReadingDirectory(true);
      void workingDirectory(active).then(value => {
        if (directoryRequest.current === request && selectedRef.current === selected) editDirectory(value || '~');
      });
    }
    setNewGroup('');
    setEditedName(undefined);
    setMessage('');
    const checking = !refreshing && sessionNamePlan(sessions, openByName.values()).verify;
    const dialog = { slot, checking };
    setSidebarOpen(false); setCreating(dialog);
    if (checking) {
      // A lower number may have been released on another device. A failed
      // passive check keeps the conservative suggestion from the last list.
      void readSessions(connected, true).catch(() => {}).finally(() =>
        setCreating(current => current === dialog ? { slot } : current));
    }
  }
  function cancelSession() {
    directoryRequest.current++; setReadingDirectory(false);
    setCreating(undefined); setMessage(''); focusTerminal();
  }
  const shortcutsBlocked = () => fileServer || forwardServer || showConnections || !servers.length ||
    document.querySelector('dialog[open], .modal-backdrop, .tab-context-menu, .terminal-context-menu');
  const previousTab = useEffectEvent(() => {
    if (shortcutsBlocked()) return;
    const target = recent.current.find(key => key !== active?.key);
    const tab = terminals.find(t => t.key === target)
      ?? terminals.find(t => t.key !== active?.key && !detached.has(t.key));
    if (tab) activate(tab);
  });
  useEffect(() => {
    if (!window.runtime.nativeCtrlTab) return;
    let composing = false;
    const start = () => { composing = true; };
    const stop = () => { composing = false; };
    window.addEventListener('compositionstart', start, true);
    window.addEventListener('compositionend', stop, true);
    window.addEventListener('blur', stop);
    const off = window.runtime.EventsOn('workspace:previous-tab', () => { if (!composing) previousTab(); });
    return () => {
      off();
      window.removeEventListener('compositionstart', start, true);
      window.removeEventListener('compositionend', stop, true);
      window.removeEventListener('blur', stop);
    };
  }, []);
  useEffect(() => {
    if (fileServer || forwardServer || showConnections || !servers.length) return;
    const shortcuts = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      const dismiss = sidebarOpen && event.key === 'Escape';
      if (!dismiss && (!event.ctrlKey || event.altKey || event.metaKey)) return;
      if (!event.shiftKey && (event.key === 'Tab' || event.code === 'Tab')) {
        if (shortcutsBlocked()) return;
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat && !window.runtime.nativeCtrlTab) previousTab();
        return;
      }
      if ((!dismiss && !event.shiftKey) || shortcutsBlocked()) return;
      if (dismiss) {
        event.preventDefault(); event.stopPropagation(); setSidebarOpen(false); focusTerminal(); return;
      }
      // Always consume the shortcut. A final press after the last prompt
      // disappears must not reach the shell as Ctrl+J (line feed).
      if (event.code === 'KeyJ') {
        if (!event.repeat) activity.waiting?.next();
      } else if (event.code === 'KeyZ' && undo) void undoClose();
      else if (event.code === 'KeyO') openStudio('tabs');
      else if (event.code === 'KeyT' && canCreate) startSession();
      else if (event.code === 'KeyP') { setSidebarOpen(false); setSwitching({}); }
      else return;
      event.preventDefault(); event.stopPropagation();
    };
    window.addEventListener('keydown', shortcuts, true);
    return () => window.removeEventListener('keydown', shortcuts, true);
  });
  useEffect(() => {
    const tab = stackRef.current?.closest('.terminal-area')?.querySelector('.terminal-tab.active, .group-toggle[aria-current=true]');
    if (!tab?.parentElement) return;
    const reveal = () => tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const observer = new ResizeObserver(reveal);
    observer.observe(tab.parentElement);
    return () => observer.disconnect();
  }, [active?.key, active?.group, active?.label, collapsedGroups]);

  useEffect(() => {
    if (layout !== 'single') {
      stackRef.current?.querySelector('.terminal-pane.focused')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [focusedId, layout, panes.length]);

  async function open(name: string, create = false, slot = focusedId, destination = selected) {
    // A task may belong to a different host and have no open PTY yet.
    const host = servers.find(s => s.input.connectionId === destination);
    const info = host?.info;
    if (!info || !destination || !isCurrentConnection(destination, info)) return;
    const existing = terminals.find(t => t.name === name && t.connectionId === destination);
    if (existing && !(create && existing.restoreError)) {
      setCreating(undefined); activate(existing, slot);
      if (existing.restoreError) void retryTab(existing);
      return;
    }
    const openingKey = JSON.stringify([destination, name]);
    if (opening.current.has(openingKey)) return;
    opening.current.add(openingKey);
    setSessionError(info, undefined, '');
    const entering = `正在进入 ${name}…`;
    setBusy(true); setMessage(entering);
    prepareTerminal();
    try {
      let workingDirectory = create ? cwd.trim() : '';
      // Linux resolves home-relative paths in the login shell. The ConPTY
      // agent understands "~/" itself. No SFTP request gates session creation.
      if (create && !host?.input.local) {
        workingDirectory = sessionDirectory(workingDirectory, '~');
      } else if (host?.input.local && workingDirectory === '~') workingDirectory = '';
      const grid = estimateGrid();
      const result = await desktop.openSession({ connectionId: destination, name, cwd: workingDirectory, cols: grid?.cols, rows: grid?.rows, existingOnly: !create });
      if (!isCurrentConnection(destination, info)) {
        await desktop.closeTerminal(result.terminalId).catch(() => undefined);
        return;
      }
      setSessionError(info, undefined, '进入会话');
      const group = create ? groupName(newGroup) : groupFor(destination, name);
      if (create) forgetLabel(destination, result.sessionName);
      const item = { key: existing?.key ?? crypto.randomUUID(), group, connectionId: destination, local: host?.input.local,
        cwd: workingDirectory, id: result.terminalId, name: result.sessionName, label: labelFor(destination, result.sessionName),
        backend: result.backend, cols: grid?.cols, rows: grid?.rows };
      if (existing) {
        // Only an explicit creation may replace a vanished session.
        if (!tabsRef.current.some(t => t.key === existing.key && t.id === existing.id && t.restoreError)) {
          await desktop.closeTerminal(item.id).catch(() => undefined);
          return;
        }
        setTerminals(current => current.map(t => t.key === item.key ? { ...t, ...item, ended: false, restoreError: undefined } : t));
        if (existing.id && existing.id !== item.id) void desktop.closeTerminal(existing.id).catch(() => {});
      } else setTerminals(current => [...current, item]);
      setCreating(undefined);
      if (placeOpenedTab(item.key, slot, selectedRef.current === selected)) focusTerminal();
      guideAction('opened');
      window.setTimeout(() => void refresh(), 500);
    } catch (error) {
      setSessionError(info, errorMessage(error), '进入会话');
      if (destination !== selected) setMessage('无法进入 ' + name + ' · ' + errorMessage(error));
    } finally {
      opening.current.delete(openingKey);
      setMessage(current => current === entering ? '' : current);
      setBusy(false);
    }
  }

  async function kill(name: string, connectionId = selected!) {
    try {
      const info = servers.find(s => s.input.connectionId === connectionId)?.info;
      if (!info || !await desktop.confirmKill(name)) return;
      if (!isCurrentConnection(connectionId, info)) throw Error('连接已更换，请重新确认会话');
      await desktop.killSession(connectionHandle(connectionId, info.instanceId), name);
      if (!isCurrentConnection(connectionId, info)) return;
      activity.sessionKilled(connectionId, name, info.backend);
      forgetLabel(connectionId, name);
      const closed = terminals.filter((item) => item.name === name && item.connectionId === connectionId);
      await Promise.all(closed.map((item) => desktop.closeTerminal(item.id).catch(() => undefined)));
      assignGroup(connectionId, [name], '');
      removeTabs(new Set(closed.map(t => t.key)));
      await refresh();
    }
    catch (error) { setMessage(errorMessage(error)); }
  }

  function closeTerminal(key: string) {
    void closeTab(key).then(refresh);
  }

  async function disconnect() {
    if (!selected) return;
    setSidebarOpen(false);
    try {
      await removeServer(selected);
      guideAction('disconnected');
    } catch (error) { setMessage(errorMessage(error)); return; }
    setMessage(server?.input.local ? (connected?.backend === 'local' ? '已断开本机，本地控制台已结束。' : '已断开本机，tmux / screen 会话继续运行。') : '已断开；持久会话仍在服务器运行。');
  }

  const login = <ConnectionsPage onGuide={onGuide} pending={connections.pending} outcome={connections.outcome}
    openStudio={openStudio} logs={() => showLogs(true)}
    onBrowse={connections.stayHere} message={notice} report={setMessage}
    connectedAliases={new Set(servers.flatMap(s => s.info && !s.input.local && s.input.alias ? [s.input.alias.toLowerCase()] : []))}
    onBack={servers.length ? () => { connections.stayHere(); setMessage(''); setShowConnections(false); focusTerminal(); } : undefined}
    onLocal={connectLocal} connect={connect} version={updates.version}
    actions={<>{!servers.length && <TransferButton queue={queue} open={showTransfers} pendingOnly/>}{!practicing && updates.button}</>}/>;

  const remote = !!server && !!connected && !server.input.local;
  useEffect(() => {
    if (forwardServer && !isCurrentConnection(forwardServer.info.connectionId, forwardServer.info)) {
      setForwardServer(null);
      setMessage('原 SSH 连接已失效，请确认服务器后重新打开端口转发');
    }
  }, [servers, forwardServer, isCurrentConnection]);
  const monitoring = remote && monitorId === selected && !showConnections && !fileServer && !forwardServer;
  useEffect(() => { if (!monitoring) setMonitorId(undefined); }, [monitoring]);
  const serverName = server?.input.alias || server?.input.host || '';
  const serverLabel = (id: string) => {
    const input = servers.find(s => s.input.connectionId === id)?.input;
    return input?.alias || input?.host || '';
  };
  async function terminalFile(tab: OpenTerminal, path: string, download: boolean) {
    const source = servers.find(s => s.input.connectionId === tab.connectionId);
    if (!source?.info || source.input.local) return;
    const target = transferServer(source);
    try {
      const fromHome = /^~(?:[\\/]|$)/.test(path);
      let base = fromHome || absoluteRemote(path) ? '' : await workingDirectory(tab);
      let home: string | undefined;
      if (fromHome || (!absoluteRemote(base) && !absoluteRemote(path))) {
        home = await homePath(transferHandle(target));
        base = joinRemote(base, home, home);
      }
      const resolved = joinRemote(path, base, home || '');
      const file = await desktop.fileMetadata(transferHandle(target), resolved);
      if (!isCurrentConnection(tab.connectionId, source.info) || !tabsRef.current.some(t => t.id === tab.id)) return;
      if (download) {
        queue.download(target, [file]);
        setMessage('已添加到传输中心 · ' + file.name);
        return;
      }
      if (activeKeyRef.current !== tab.key) return;
      // Preserve the selected path for preview. A symlink can be read but
      // must not become editable merely because metadata resolved its target.
      setFileServer({ info: source.info, server: target, tab, home, path: file.isDir ? file.path : parentRemote(resolved),
        preview: !file.isDir && canPreview(resolved) ? resolved : undefined });
    } catch (error) { setMessage('SFTP · ' + errorMessage(error)); }
  }
  function sessionChoices(slot?: number) {
    return [
      ...terminals.filter(item => slot === undefined || (!panes.some(p => p.key === item.key) && !detached.has(item.key)))
        .map(item => ({ server: serverLabel(item.connectionId), name: tabDescription(item), group: item.group, opened: true, select: () => activate(item, slot) })),
      ...conversations.filter(session => !openByName.has(session.name))
        .map(session => ({ server: serverName, name: tabDescription(session), group: session.group, opened: false, select: () => void open(session.name, false, slot) })),
    ];
  }
  function removePane(id: number) {
    hidePane(id);
    focusTerminal();
  }
  const covered = !!(fileServer || forwardServer || showConnections);
  const activeSignal = active && activity.signals[activityKey(active)];
  const codexRun = !practicing && activeSignal?.tool === 'codex' && !activeSignal.stale && activeSignal.phase === 'running'
    ? activeSignal : undefined;
  const sessionStatus = (server?.status ?? '') + (activeSignal ? ' · ' + activityLabel(activeSignal) : '');
  function showConnectionCenter() {
    setSidebarOpen(false); setMessage(''); setShowConnections(true);
  }
  const fileTargets = fileServer ? terminals.filter(t =>
    t.id && !t.ended && !t.parked && !t.local && t.connectionId === fileServer.server.id && !detached.has(t.key)) : [];
  function attachRemoteFiles(id: string, paths: string[]) {
    const target = fileTargets.find(t => t.id === id);
    if (!target || !paths.length) throw Error('目标会话已关闭，请重新选择');
    quotePaths(paths, target.backend); // Reject unsafe paths before leaving the file browser.
    // Reattach the focused terminal's input handler before delivering the paths.
    flushSync(() => { setFileServer(null); activate(target); });
    if (!openTerminalFiles(id, paths)) setMessage('目标会话暂不可用，未插入文件路径');
  }
  const workspace = <main style={{ '--terminal-shade': wallpaperShade / 100 } as React.CSSProperties}
    className={`workspace ${sidebarOpen ? 'sidebar-open' : ''} ${collapsed || zen ? 'collapsed' : ''} ${zen ? 'zen' : ''}`}>
    {zen && !covered && <button className="exit-zen" aria-label="退出专注模式" title="退出专注模式" onClick={toggleZen}><Minimize size={17}/></button>}
    {!covered && !sidebarOpen && !zen && <WorkspaceIsland pending={connections.pending} outcome={connections.outcome}
      logs={() => showLogs(true)} recoveredAt={server?.recoveredAt} failed={!!server?.error}
      files={remote ? () => setFileServer({ info: server!.info!, server: transferServer(server!), tab: active }) : undefined}
      monitor={remote && !monitoring ? () => setMonitorId(selected!) : undefined}
      focus={active ? toggleZen : undefined} overview={() => openStudio('tabs')}
      server={serverName} serverId={remote ? selected! : undefined} session={active && tabLabel(active)}
      panes={panes.length} online={!!connected} message={message || sessionStatus} queue={queue} transfers={showTransfers} activity={activity}
      switchSession={() => setSwitching({})} connect={showConnectionCenter}/>}
    <button className="sidebar-shade" aria-label="关闭服务器列表" onClick={() => setSidebarOpen(false)}/>
    <WorkspaceSidebar reorder={order.save} progress={!showConnections && <PendingConnections items={connections.pending}/>}
      grouping={{ ...grouping, edit: () => { if (connected) setOrganizing(connected); } }}
      servers={servers} terminals={terminals} sessions={conversations} selected={selected} highlights={activity.highlights} signals={activity.signals}
      activeName={active?.name} backend={connected?.backend} local={server?.input.local}
      refreshing={refreshing} canCreate={canCreate} inert={showConnections} selectServer={selectServer} close={() => setSidebarOpen(false)}
      onConnect={showConnectionCenter}
      disconnect={disconnect} retry={recover} refresh={refresh} create={() => startSession()}
      open={name => { setSidebarOpen(false); void open(name); }} kill={kill}/>
    <section className={'terminal-area' + (toolsShown ? ' tools-expanded' : '')} inert={showConnections || undefined}>
      <div className="tab-bar">
        <button className="icon desktop-toggle" aria-label="切换侧栏" title="切换侧栏" aria-expanded={!collapsed} onClick={() => { setCollapsed(!collapsed); focusTerminal(); }}><PanelLeft size={17}/></button>
        <button className="icon mobile-menu" aria-label="服务器和会话" aria-expanded={sidebarOpen} onClick={() => { stackRef.current?.querySelector<HTMLTextAreaElement>('.focused textarea')?.blur(); setSidebarOpen(true); }}><PanelLeft size={18}/></button>
        <nav aria-label="终端标签" onTouchStart={e => {
          swipe.current = isAndroid && e.touches.length === 1 ?
            { x: e.touches[0].clientX, y: e.touches[0].clientY, at: performance.now() } : undefined;
        }} onTouchCancel={() => { swipe.current = undefined; }} onTouchEnd={e => {
          const start = swipe.current; swipe.current = undefined;
          if (!start || !e.changedTouches.length || performance.now() - start.at > 420) return;
          const dx = start.x - e.changedTouches[0].clientX;
          if (Math.abs(dx) < 44 || Math.abs(dx) < Math.abs(start.y - e.changedTouches[0].clientY) * 1.4) return;
          const list = groupTabs(terminals).flatMap(group => group.items);
          const i = list.findIndex(tab => tab.key === active?.key);
          const next = list[i + Math.sign(dx)];
          if (i !== -1 && next) { activate(next); haptic('select'); }
        }}>{groupTabs(terminals).map(({ name, items }) => {
          const folded = !!name && collapsedGroups.includes(name);
          return <Fragment key={name ? 'group:' + name : 'tab:' + items[0].key}>
            {name && <GroupButton name={name} count={items.length} collapsed={folded}
              current={folded && active?.group === name ? tabLabel(active) : undefined}
              stale={folded ? items.filter(t => activity.signals[activityKey(t)]?.stale).length : 0}
              waiting={folded && items.some(t => liveWait(activity.signals[activityKey(t)]))} toggle={() => toggleGroup(name)}/>}
            {!folded && items.map(item => {
              const state = activity.signals[activityKey(item)];
              const title = `${serverLabel(item.connectionId)} · ${tabDescription(item)}` + (state ? ' · ' + activityLabel(state) : '');
              const edit = () => setEditingTab(item.key);
              return <TerminalTab key={item.key} label={title} previewId={item.id} group={name} onEdit={edit} active={active?.key === item.key} enabled={!isAndroid && !!item.id && !item.ended && !item.parked} onDetach={() => void detach(item)}
                onClose={() => closeTerminal(item.key)}
                onCloseOthers={terminals.length > 1 ? () => { void closeOthers(item.key).then(refresh); focusTerminal(); } : undefined}
                onKill={() => void kill(item.name, item.connectionId)}>
                <button className="tab-select" aria-label={title} title={title} aria-current={active?.key === item.key} onClick={() => activate(item)} onDoubleClick={edit}>
                  <ActivityIcon value={state} unread={activity.records.some(n => n.id === activityKey(item) && n.unread)}/>
                  <span><span className="tab-server">{serverLabel(item.connectionId)} · </span>
                    {name && <span className="tab-group-mobile">{name}</span>}{tabLabel(item)}{item.restoreError ? ' · 恢复失败' : item.parked && ' · 休眠'}</span>
                </button>
                {active?.key === item.key && <button className="tab-action" title="标签命名与分组" aria-label="标签命名与分组" onClick={edit}><Pencil size={14}/></button>}
                {!isAndroid && !practicing && <button className="tab-action" title="脱出为独立窗口" aria-label="脱出为独立窗口" disabled={!item.id || item.ended || item.parked} onClick={() => void detach(item)}><ArrowUpRight size={15}/></button>}
                <button className="tab-action" title="关闭标签，会话继续运行" aria-label={`关闭标签 ${tabLabel(item)}`} onClick={() => void closeTerminal(item.key)}><X size={15}/></button>
              </TerminalTab>;
            })}
          </Fragment>;
        })}</nav>
        <button data-guide="new" className="icon" title="新建会话 (Ctrl+Shift+T)" aria-label="新建会话" disabled={!canCreate} onClick={() => startSession()}><Plus size={18}/></button>
        <button className="icon" title="会话总览 (Ctrl+Shift+O)" aria-label="会话总览" onClick={() => openStudio('tabs')}><LayoutGrid size={17}/></button>
        <button className="icon switch-button" title="切换会话 (Ctrl+Shift+P)" aria-label="切换会话" onClick={() => setSwitching({})}><Search size={16}/><span>切换会话</span><kbd>Ctrl ⇧ P</kbd></button>
        <button type="button" className="icon compact-toggle" aria-label="工具和连接状态" aria-expanded={toolsShown}
          title={message || server?.status} onClick={() => setToolsShown(value => !value)}>
          <Ellipsis size={19}/><i className={connected ? 'online' : ''}/>{message && <b>!</b>}
        </button>
        <TransferButton queue={queue} open={showTransfers} pendingOnly/>
      </div>
      <TerminalTools onGuide={onGuide} idleMinutes={idleMinutes} setIdleMinutes={setIdleMinutes} server={serverName} scope={selected ? copyScope(selected) : ''} terminalId={active && !active.ended && !active.parked && !detached.has(active.key) ? active.id : undefined}
        activity={<ActivityPanel feed={activity} server={server} active={active} onReturn={focusTerminal}/>}
        monitor={() => setMonitorId(selected!)}
        remote={remote} layout={layout} setLayout={setLayout} removePane={() => hidePane(focusedId)} onReturn={focusTerminal}
        files={() => setFileServer({ info: server!.info!, server: transferServer(server!), tab: active })} forwards={() => setForwardServer({ info: forwardingConnection(connected!), name: serverName })}
        fontSize={fontSize} setFontSize={setFontSize} shade={wallpaperShade} setShade={setWallpaperShade}
        renderer={renderer} setRenderer={setRenderer} lowLatency={lowLatency} setLowLatency={setLowLatency} mode={predictionMode} setMode={changePredictionMode}/>
      <div ref={stackRef} className={`terminal-stack layout-${layout}`}
        onTouchStartCapture={e => { pinch.current = touchDistance(e); }}
        onTouchMoveCapture={e => {
          if (!pinch.current || e.touches.length !== 2 || covered || studio) return;
          if (pinch.current - touchDistance(e) > 46) { pinch.current = 0; openStudio('tabs'); }
        }}>
        <div className="pane-canvas" style={{
          '--pane-cols': geometry.cols,
          '--pane-rows': geometry.rows,
        } as React.CSSProperties}>
          {terminals.map(item => {
            const pane = panes.find(p => p.key === item.key);
            const focused = active?.key === item.key;
            const visible = !!pane && (layout !== 'single' || focused);
            const title = serverLabel(item.connectionId) + ' · ' + tabDescription(item);
            return <div key={item.key} style={pane && paneStyle(pane)} data-pane-id={pane?.id}
              className={`terminal-pane ${visible ? 'visible' : ''} ${focused ? 'focused' : ''} ${liveWait(activity.signals[activityKey(item)]) ? 'ai-waiting' : ''}`}>
              {pane && layout !== 'single' && <div className="pane-title">
                <button className="pane-name" title={title} onClick={() => activate(item)}>
                  <span className="pane-server">{serverLabel(item.connectionId)} · </span>{tabLabel(item)}{activity.signals[activityKey(item)] && ' · ' + activityLabel(activity.signals[activityKey(item)])}
                </button>
                <button title="更换此分屏的会话" aria-label={`更换分屏 ${panes.indexOf(pane) + 1} 的会话`} onClick={() => { selectTab(item.key); setSwitching({ slot: pane.id }); }}>
                  <ArrowLeftRight size={14}/>
                </button>
                <button title="移出分屏，保留标签" aria-label={`移出分屏 ${tabLabel(item)}`}
                  onClick={() => removePane(pane.id)}><X size={15}/></button>
              </div>}
              {detached.has(item.key) ? <div className="terminal-empty"><h2>{tabLabel(item)}</h2><p>已在独立窗口中打开</p><button className="secondary" onClick={() => void detach(item)}>显示窗口</button></div>
                : item.id && !item.parked ? <TerminalPane key={item.id} item={item} server={serverLabel(item.connectionId)} scope={copyScope(item.connectionId)} focused={focused && !covered} active={visible && !covered} renderer={renderer} lowLatency={lowLatency} fontSize={fontSize}
                  codexRun={focused ? codexRun : undefined} predictionEnabled={predictionAllowed(item)} onToggleFocus={toggleZen}
                  onRetry={() => void retryTab(item)} onFile={item.local || item.ended ? undefined : (path, download) => void terminalFile(item, path, download)} onFocus={() => selectTab(item.key)}/>
                  : <div className="terminal-empty">{item.restoreError ? <>
                    <h2>{tabLabel(item)}</h2><p role="alert">{item.restoreError}</p>
                    <button type="button" className="secondary" onClick={() => void retryTab(item)}>重试此标签</button>
                  </> : item.parked ? '正在恢复休眠会话…' : '等待恢复远端会话…'}</div>}
            </div>;
          })}
          {layout !== 'single' && panes.map((pane, index) => pane.key === null &&
            <section key={pane.id} data-pane-id={pane.id} style={paneStyle(pane)} aria-label={`空分屏 ${index + 1}`}
              className={`terminal-pane visible empty-pane ${pane.id === focusedId ? 'focused' : ''}`}>
              <div className="pane-title">
                <button className="pane-name" onClick={() => { focusPane(pane.id); focusTerminal(); }}>选择会话</button>
                <button title="新建会话" aria-label={`在分屏 ${index + 1} 新建会话`} disabled={!canCreate}
                  onClick={() => { focusPane(pane.id); startSession(undefined, pane.id); }}><Plus size={16}/></button>
                <button title="移除此分屏" aria-label={`移除空分屏 ${index + 1}`} onClick={() => removePane(pane.id)}><X size={15}/></button>
              </div>
              <div className="pane-chooser" onFocusCapture={() => focusPane(pane.id)} onPointerDown={() => focusPane(pane.id)}>
                <SessionList pane grouping={grouping} choices={sessionChoices(pane.id)} busy={busy}/>
              </div>
            </section>)}
          {layout !== 'single' && <PaneDividers handles={geometry.handles} view={view} commit={showView}/>}
        </div>
        {server && !active && layout === 'single' && <WorkspaceStart
          key={server.input.connectionId} server={server} sessions={conversations} grouping={grouping} refreshing={refreshing} busy={busy}
          create={() => startSession()} open={name => void open(name)} retry={() => recover(server.input)}/>}
      </div>
      <div className="status" role="status"><i className={connected ? 'online' : ''}/><span>{message || `${serverName} · ${sessionStatus}`}</span>
        {remote && selected && <Latency id={selected}/>}
        <TransferButton queue={queue} open={showTransfers}/>
        <button className="icon zen-control" aria-label="专注模式" title="专注模式 · 双击终端空白处" disabled={!active} onClick={toggleZen}><Maximize size={14}/></button>
        {codexRun ? <small title="Codex 工作中，输入文字后按 Tab 排队。具体行为以终端提示为准。">Tab 排到下一轮　Enter 追加到当前轮</small>
          : <small title="按住 Shift 拖动选字">拖动选择　复制 Ctrl+Shift+C　粘贴 Ctrl+Shift+V</small>}
        {!practicing && updates.button}
      </div>
    </section>
    {!covered && undo && <div className="undo-close" role="status"><span>{undo.label}</span>
      <button title="撤销关闭 (Ctrl+Shift+Z)" onClick={() => void undoClose()}>撤销</button></div>}
    {organizing && organizing === connected && selected && <ConversationGroups server={serverName} conversations={conversations}
      groups={groups} close={() => setOrganizing(undefined)} save={(names, group) => {
        assignGroup(selected, names, group);
        if (names.length >= 2 && group.trim()) guideAction('grouped');
        setOrganizing(undefined);
      }}/>}
    {editing && <TabEditor key={editing.key} tab={editing} tabs={members} server={serverLabel(editing.connectionId)} close={closeEditor}
      save={(label, group, whole) => {
        editTab(editing, label, group, whole);
        if (label.trim()) guideAction('renamed');
        closeEditor();
      }}/>}
    {creating && <Dialog title="新建会话" busy={busy} close={cancelSession}>
      <form onSubmit={event => { event.preventDefault(); if (canCreate && !checkingName && !proposed.error && (sessionExists || !readingDirectory) && proposed.name) void open(proposed.name, !sessionExists, creating.slot); }}>
        <p>{serverName} · {connected?.backend}</p>
        <label>会话名称<input ref={nameInput} required value={newName} onChange={e => setEditedName(e.target.value)} /></label>
        {resumeName && <p className="session-resume">
          <span>关闭标签会保留会话 <strong>{resumeName}</strong></span>
          <button type="button" disabled={!canCreate} onClick={() => void open(resumeName, false, creating.slot)}>重新进入</button>
        </p>}
        {proposed.error ? <p className="message" role="alert">{proposed.error}</p> :
          proposed.changed && <p role="status">tmux 会将点替换为下划线，实际名称为 <code>{proposed.name}</code></p>}
        {sessionExists ? <p role="status">此会话已存在，可以直接进入。</p> : <label>工作目录{readingDirectory && ' · 正在读取当前目录…'}{server?.input.local
          ? <input value={cwd} onChange={e => editDirectory(e.target.value)} placeholder="~" />
          : <RemotePathInput key={selected} connectionId={selected ?? ''} directory={null} value={cwd} onChange={editDirectory} directoriesOnly label="工作目录" placeholder="~" disabled={!connected} />}</label>}
        {!sessionExists && <GroupPicker groups={groups} group={newGroup} setGroup={setNewGroup}/>}
        {message && <p className="message" role="status">{message}</p>}
        <footer><button className="secondary" type="button" disabled={busy} onClick={cancelSession}>取消</button>
          <button data-guide="create" className="primary" disabled={!canCreate || checkingName || !!proposed.error || (!sessionExists && readingDirectory) || !proposed.name}>{busy ? '正在进入…' : checkingName ? '核对会话名…' : sessionExists ? '进入已有会话' : '创建并进入'}</button></footer>
      </form>
    </Dialog>}
    {switching && <SessionSwitcher grouping={grouping} commands={switching.slot !== undefined ? undefined : [
      ...(activity.waiting ? [{ name: '前往下一个等待确认的 AI 会话', run: activity.waiting.next }] : []),
      { name: '左右分屏', run: () => setLayout('columns') },
      { name: '上下分屏', run: () => setLayout('rows') },
      ...(layout === 'single' ? [] : [{ name: '减少分屏', run: () => removePane(focusedId) }]),
      ...(remote ? [
        { name: '打开文件管理 SFTP', run: () => setFileServer({ info: server!.info!, server: transferServer(server!), tab: active }) },
        { name: '查看 GPU 与资源监控', run: () => setMonitorId(selected!) },
      ] : []),
      ...(server && !server.input.local ? [{ name: '重连当前服务器', run: () => reconnect(server.input) }] : []),
      ...(canCreate ? [{ name: '新建会话', run: () => startSession() }] : []),
      { name: '切换黑暗模式', run: () => changeTheme('dark') },
      { name: '切换白天模式', run: () => changeTheme('light') },
      { name: '切换自动模式', run: () => changeTheme('auto') },
      { name: '查看连接记录', run: () => showLogs(true) },
      { name: '会话总览', run: () => openStudio('tabs') },
      { name: '工作区快照', run: () => openStudio('layouts') },
      { name: '传输中心', run: showTransfers },
      ...(active ? [{ name: '专注模式', run: toggleZen }] : []),
    ]} pane={switching.slot !== undefined} choices={sessionChoices(switching.slot)} close={() => { setSwitching(undefined); focusTerminal(); }}/>}
  </main>;
  return <>
    {logs && <Log dismiss={() => showLogs(false)}/>}
    {studio && <Studio initial={studio} servers={servers} terminals={terminals} selected={selected} view={view}
      unopened={unopened} collapsedGroups={collapsedGroups} detached={detached} signals={activity.signals} pending={!!connections.pending.length}
      close={dismissStudio} dismiss={dismissStudio}
      visit={tab => { dismissStudio(); setShowConnections(false); activate(tab); }}
      arrange={next => { dismissStudio(); setShowConnections(false); showView(next); }}
      selectHost={id => { dismissStudio(); setShowConnections(false); selectServer(id);
        const target = servers.find(s => s.input.connectionId === id);
        if (target && !target.info) recover(target.input);
      }}
      connectHost={alias => { dismissStudio(); void connect({ connectionId: crypto.randomUUID(), alias, host: alias, port: 22, username: '', authMethod: 'auto' }); }}
      applyPreset={plan => { dismissStudio(); setShowConnections(false); setZen(false); setMessage(''); applyPreset(plan); }}/>}
    {forwardServer && <Forwards key={forwardServer.info.instanceId} info={forwardServer.info} serverName={forwardServer.name} dismiss={() => setForwardServer(null)}
      onBack={() => { setForwardServer(null); focusTerminal(); }}/>}
    {fileServer && <FilePage key={transferHandle(fileServer.server)} location={fileServer} stale={!isCurrentConnection(fileServer.server.id, fileServer.info)} queue={queue} showTransfers={showTransfers}
      targets={fileTargets} onAttach={attachRemoteFiles}
      createHere={canCreate && selected === fileServer.server.id ? startSession : undefined}
      onBack={() => { setFileServer(null); focusTerminal(); }}/>}
    <div style={{ display: fileServer || forwardServer ? 'none' : 'contents' }}>
      {servers.length > 0 && workspace}{(servers.length === 0 || showConnections) && login}
    </div>
    {transfersOpen && <TransferCenter queue={queue} close={() => { setTransfersOpen(false); if (!fileServer) focusTerminal(); }}/>}
    {monitoring && <Monitor id={monitorId} name={serverName} dismiss={() => setMonitorId(undefined)} close={() => { setMonitorId(undefined); focusTerminal(); }}/>}
    <CredentialPrompt report={setMessage} suspended={coveredByPractice}/>
    {updates.dialog}
  </>;
}
