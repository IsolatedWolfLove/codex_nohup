import { useEffect, useMemo, useRef, useState } from 'react';
import type { AIHealth, AIStatus, TerminalEvent } from '../../shared/contracts';
import { desktop } from './desktop-api';
import { practicing } from './guide/events';
import type { OpenTerminal, ServerConnection } from './use-workspace';
import { groupTabs, tabLabel } from './workspace';
import { activity, activityKey, activityLabel, activePhase, liveWait, preferences, prefKey, shouldAlert,
  type Activity, type Phase, type Preferences, type SessionActivity, type Tool } from './activity';
import { ReceivedResults, monitorKey } from './ai-history';
import { useAIMonitor } from './use-ai-monitor';
import { useSSHKeepAlive } from './use-ssh-keepalive';

export { monitorKey };
export type AITask = { id: string; title: string; event: SessionActivity; offline?: boolean; unread?: boolean };
type Notice = AITask & { key: string; body: string; at: number; unread: boolean; highlight?: Activity };
type HookEvent = Extract<TerminalEvent, { type: 'ai' }>;
const recordLimit = 300;

function markRead(list: Notice[], matches: (notice: Notice) => boolean) {
  if (!list.some(n => n.unread && matches(n))) return list;
  return list.map(n => n.unread && matches(n) ? { ...n, unread: false } : n);
}
function titleFor(server: ServerConnection, name: string, tab?: OpenTerminal) {
  return (server.input.alias || server.input.host || 'Nohop Codex') + ' · ' + (tab ? tabLabel(tab) : name);
}
function noticeFor(server: ServerConnection, tab: OpenTerminal | undefined, event: SessionActivity,
  prefs: Preferences, focused: boolean, offline = false): Notice {
  const id = activityKey(event);
  const key = tab?.key ?? id;
  const highlight = (event.phase === 'done' || event.phase === 'waiting') && shouldAlert(event, prefs, key, false) ? event : undefined;
  return { id, key, title: titleFor(server, event.name, tab), body: activityLabel(event), at: event.at,
    event, unread: !focused && event.phase !== 'cancelled', highlight, offline };
}

export function useActivity(servers: ServerConnection[], tabs: OpenTerminal[], current: string | undefined,
  visit: (tab: OpenTerminal, target?: number) => void, report: (message: string) => void,
  attach?: (connectionId: string, name: string) => void) {
  const [prefs, setPrefs] = useState(preferences);
  const keepAlive = useSSHKeepAlive(servers);
  const [records, setRecords] = useState<Notice[]>([]);
  const [signals, setSignals] = useState<Record<string, SessionActivity>>({});
  const [toast, setToast] = useState<Notice>();
  const [flash, setFlash] = useState<Activity>();
  const states = useRef<Record<string, SessionActivity>>({});
  const [received] = useState(() => new ReceivedResults());
  const lastAlert = useRef(new Map<string, number>());
  const detachedFocus = useRef('');
  const lastWaiting = useRef<string>(undefined);
  useEffect(() => { lastWaiting.current = undefined; }, [current]);
  const live = useRef({ servers, tabs, current, visit, report, prefs, records, attach });
  live.current = { servers, tabs, current, visit, report, prefs, records, attach };
  const monitor = useAIMonitor(servers, report, (connectionId, tool) => {
    for (const [id, value] of Object.entries(states.current)) {
      if (value.connectionId === connectionId && value.tool === tool) delete states.current[id];
    }
    setToast(n => n?.event.connectionId === connectionId && n.event.tool === tool ? undefined : n);
    setRecords(list => markRead(list, n => n.event.connectionId === connectionId && n.event.tool === tool && n.event.phase === 'waiting'));
    setSignals({ ...states.current });
  }, (id, faults) => lose(id, undefined, faults));
  const change = (patch: Partial<Preferences>) => {
    const next = { ...live.current.prefs, ...patch };
    setPrefs(next);
    try { localStorage.setItem(prefKey, JSON.stringify(next)); } catch { report('通知设置仅在本次运行中生效'); }
  };

  const previousTabs = useRef(tabs);
  const identities = useRef(new Map<string, string>());
  useEffect(() => {
    const hosts = new Set<string>();
    const replaced = new Set<string>();
    for (const server of servers) {
      const id = server.input.connectionId;
      hosts.add(id);
      if (!server.info) continue;
      const identity = monitorKey(server);
      const old = identities.current.get(id);
      if (old && old !== identity) replaced.add(id);
      identities.current.set(id, identity);
    }
    const open = new Set(tabs.map(activityKey));
    const closed = new Map(previousTabs.current.filter(tab => !open.has(activityKey(tab))).map(tab => [activityKey(tab), tab]));
    previousTabs.current = tabs;
    let changed = false;
    for (const [id, event] of Object.entries(states.current)) {
      // Closing a tab releases the PTY. The host listener still owns live
      // tmux badges and may receive no further hook until the turn ends.
      const tab = closed.get(id);
      const keep = tab?.backend === 'tmux' && !tab.ended && event.tool !== 'terminal' && activePhase(event.phase);
      if (!hosts.has(event.connectionId) || replaced.has(event.connectionId) || (tab && !keep)) {
        delete states.current[id];
        changed = true;
      }
    }
    for (const id of lastAlert.current.keys()) if (!open.has(id)) lastAlert.current.delete(id);
    if (changed) setSignals({ ...states.current });
    setToast(n => n && open.has(n.id) && !replaced.has(n.event.connectionId) ? n : undefined);
    setRecords(list => markRead(replaced.size ? list.filter(n => !replaced.has(n.event.connectionId)) : list,
      n => !hosts.has(n.event.connectionId) || (closed.has(n.id) && !n.offline)));
  }, [tabs, servers]);

  function sessionKilled(connectionId: string, name: string, backend: string) {
    const id = activityKey({ connectionId, name, backend });
    delete states.current[id];
    setSignals({ ...states.current });
    readNotices(id);
  }

  function readNotices(id?: string, auto = false) {
    // An automatically restored foreground PTY should not acknowledge last
    // night's results before the user can see the catch-up summary.
    setRecords(list => markRead(list, n => (!id || n.id === id) && (!auto || !n.offline)));
    setToast(n => !id || n?.id === id ? undefined : n);
  }
  useEffect(() => {
    const read = () => {
      if (!document.hasFocus() || !current) return;
      const tab = live.current.tabs.find(t => t.id === current);
      if (tab) readNotices(activityKey(tab), true);
    };
    read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, [current]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), 5600);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(undefined), 3000);
    return () => clearTimeout(timer);
  }, [flash]);
  function open(id: string, target?: number) {
    const { tabs, visit, attach, report, records, servers } = live.current;
    const tab = tabs.find(t => (t.id && t.id === id) || activityKey(t) === id);
    readNotices(tab ? activityKey(tab) : id);
    if (tab) { visit(tab, target); return; }
    const event = states.current[id] ?? records.find(n => n.id === id)?.event;
    if (event && attach && servers.some(s => s.input.connectionId === event.connectionId && s.info)) {
      attach(event.connectionId, event.name);
    } else report('该终端已关闭或服务器尚未连接');
  }
  function snapshot(server: ServerConnection, rows: AIStatus[], health: AIHealth) {
    const { tabs, prefs } = live.current;
    const connectionId = server.input.connectionId;
    const byId = new Map(tabs.map(t => [activityKey(t), t]));
    const unseen = received.take(server, rows.filter(row => !activePhase(row.phase)));
    const notices: Notice[] = [];
    // Only an authoritative snapshot for this login can retire a stale badge.
    // No snapshot or a broken hook is not evidence of completion.
    for (const [id, event] of Object.entries(states.current)) {
      if (event.connectionId === connectionId && event.tool !== 'terminal' && activePhase(event.phase) &&
          health[event.tool] === 'ok') delete states.current[id];
    }
    for (const row of rows) {
      const event: SessionActivity = { connectionId, name: row.sessionName, tool: row.tool, phase: row.phase, at: row.at, start: row.start };
      const id = activityKey(event);
      if (activePhase(row.phase)) {
        if (health[row.tool] !== 'ok') event.stale = true;
      } else {
        if (!unseen.delete(row.eventId)) continue;
        notices.push(noticeFor(server, byId.get(id), event, prefs, false, true));
      }
      states.current[id] = event;
    }
    if (notices.length) setRecords(list => [...notices.slice().reverse(), ...list].sort((a, b) => b.at - a.at).slice(0, recordLimit));
    setSignals({ ...states.current });
  }
  function receive(terminalId: string, tool: Tool, phase: Phase | 'idle', hook?: HookEvent) {
    const { tabs, servers, current, prefs, report } = live.current;
    if (tool === 'terminal' && phase !== 'test' && !prefs.terminal) return;
    const direct = terminalId ? tabs.find(t => t.id === terminalId) : undefined;
    const connectionId = hook?.connectionId ?? (direct ? direct.connectionId : '');
    const server = servers.find(s => s.input.connectionId === connectionId);
    if (!server || (!direct && !hook?.sessionName)) return;
    const name = hook?.sessionName || (direct?.backend === 'screen' ? direct.name.replace(/^\d+\./, '') : direct?.name ?? '');
    const id = activityKey({ connectionId, name });
    const tab = tabs.find(t => activityKey(t) === id);
    if (tool === 'terminal' && (!tab || tab.ended)) return;
    const now = Date.now();
    const prev = states.current[id];
    if (phase === 'idle') {
      if (tool === 'codex' && prev?.tool === tool && prev.phase === 'running') {
        delete states.current[id];
        setSignals({ ...states.current });
      }
      return;
    }
    if (hook?.eventId && !activePhase(phase) && !received.take(server, [{ tool: hook.tool, eventId: hook.eventId }]).size) return;
    // OSC progress cannot turn an active Codex session into a manual approval.
    if (tool === 'terminal' && phase === 'waiting' && prev?.tool === 'codex') return;
    const progress = tool === 'terminal' && (phase === 'waiting' || phase === 'failed');
    const owner = progress && prev?.tool === 'agy' && activePhase(prev.phase) ? 'agy' : tool;
    const next = activity(prev, owner, phase, hook?.at ?? now, !!hook?.eventId);
    if (!next) return;
    const event: SessionActivity = { ...next, name, connectionId, start: hook?.start ?? next.start };
    if (phase !== 'test' && (tool !== 'terminal' || progress)) {
      if (prev?.phase === 'waiting') setRecords(list => markRead(list, n => n.id === id && n.event.phase === 'waiting'));
      setToast(n => n?.id === id ? undefined : n);
      states.current[id] = event;
      setSignals({ ...states.current });
    }
    if (phase === 'running' || phase === 'background') return;
    const focused = !!tab?.id && ((current === tab.id && document.hasFocus() && document.visibilityState === 'visible') || detachedFocus.current === tab.id);
    if (phase !== 'test' && now - (lastAlert.current.get(id) ?? 0) < 2000 && tool === 'terminal') return;
    if (tab) lastAlert.current.set(id, now);
    const notice = noticeFor(server, tab, event, prefs, focused);
    if (focused && notice.highlight) setFlash(notice.highlight);
    setRecords(list => [notice, ...list].slice(0, recordLimit));
    // A closed tab can still appear in the task overview without causing a
    // native popup targeting a missing or retired PTY.
    if (!tab?.id || tab.ended || !shouldAlert(event, prefs, tab.key, focused)) return;
    setToast(notice);
    if (practicing) return;
    if (import.meta.env.MODE !== 'android') {
      void desktop.notifyTerminal(tab.id, notice.title, notice.body, prefs.sound).catch(() => report('系统通知不可用，已保留应用内提醒'));
    } else if (prefs.android && !window.nohopAlerts?.show(tab.id, notice.title, notice.body)) {
      report('请检查 Android 系统的通知权限，已保留应用内提醒');
    }
  }
  function lose(connectionId: string, only?: string, faults?: AIHealth) {
    const affected = new Set<string>();
    for (const [id, event] of Object.entries(states.current)) {
      if (connectionId !== event.connectionId || (only && only !== id)) continue;
      if (faults && (event.stale || !activePhase(event.phase) || event.tool === 'terminal' ||
          !faults[event.tool] || faults[event.tool] === 'ok')) continue;
      affected.add(id);
      if (event.tool === 'terminal') delete states.current[id];
      else if (activePhase(event.phase)) states.current[id] = { ...event, stale: true };
    }
    if (!affected.size) return;
    setToast(n => n && affected.has(n.id) ? undefined : n);
    setRecords(list => list.map(n => affected.has(n.id) && (n.highlight || (n.unread && n.event.phase === 'waiting'))
      ? { ...n, highlight: undefined, unread: n.unread && n.event.phase !== 'waiting' } : n));
    setSignals({ ...states.current });
  }
  useEffect(() => {
    const off = desktop.onTerminalEvent(event => {
      if (event.type === 'exit') {
        const tab = live.current.tabs.find(t => t.id && t.id === event.terminalId);
        if (tab) lose(tab.connectionId, activityKey(tab));
        return;
      }
      if (event.type !== 'ai' && event.type !== 'ai-health' && event.type !== 'ai-snapshot' &&
          event.type !== 'ai-offline' && event.type !== 'disconnected') return;
      const server = live.current.servers.find(s => s.input.connectionId === event.connectionId);
      if (!server?.info || ('instanceId' in event && event.instanceId && event.instanceId !== server.info.instanceId)) return;
      if (event.type === 'ai') receive(event.terminalId, event.tool, event.phase, event);
      else if (event.type === 'ai-offline' || event.type === 'disconnected') {
        lose(event.connectionId);
        monitor.offline(server, event.type === 'disconnected');
      } else {
        monitor.heartbeat(server, event.health);
        if (event.type === 'ai-snapshot') snapshot(server, event.snapshot ?? [], event.health);
      }
    });
    const click = window.runtime.EventsOn('ai:open', (payload: { id: string } | string) => {
      const id = typeof payload === 'string' ? payload : payload?.id;
      if (id) open(id);
    });
    const permission = window.runtime.EventsOn('ai:permission', (payload: { granted: boolean }) => {
      const allowed = payload?.granted === true;
      change({ android: allowed });
      if (!allowed) live.current.report('未授予通知权限，仍可查看应用内提醒');
    });
    const channel = practicing || typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('nohop:activity');
    if (channel) channel.onmessage = ({ data }) => {
      if (data.phase) receive(data.id, 'terminal', data.phase);
      else if (data.focused && data.id) {
        detachedFocus.current = data.id;
        const tab = live.current.tabs.find(t => t.id === data.id);
        if (tab) readNotices(activityKey(tab));
      } else if (detachedFocus.current === data.id) detachedFocus.current = '';
    };
    return () => { off(); click(); permission(); channel?.close(); };
  }, []);
  const highlights = new Map<string, Activity>();
  for (const { id, key, unread, highlight } of records) {
    if (highlight && signals[id] === highlight && (unread || highlight === flash) && !prefs.quiet && !prefs.muted.includes(key)) {
      highlights.set(id, highlight);
    }
  }
  const tasks = useMemo(() => {
    const byId = new Map(tabs.map(t => [activityKey(t), t]));
    const byHost = new Map(servers.map(s => [s.input.connectionId, s]));
    const result: AITask[] = [];
    for (const [id, event] of Object.entries(signals)) {
      const host = byHost.get(event.connectionId);
      if (!host || event.tool === 'terminal' || !activePhase(event.phase)) continue;
      result.push({ id, event, title: titleFor(host, event.name, byId.get(id)) });
    }
    result.sort((a, b) => Number(b.event.phase === 'waiting') - Number(a.event.phase === 'waiting') || b.event.at - a.event.at);
    for (const n of records) if (byHost.has(n.event.connectionId) && n.event.tool !== 'terminal' &&
      ['done', 'failed', 'cancelled'].includes(n.event.phase)) result.push(n);
    return result;
  }, [signals, records, servers, tabs]);
  // A read alert can still require input. Count only confirmed live states.
  function isWaiting(tab: OpenTerminal) {
    const event = signals[activityKey(tab)];
    return !!tab.id && !tab.ended && liveWait(event) && event.tool !== 'terminal';
  }
  const count = tabs.filter(isWaiting).length;
  const waiting = count ? {
    count,
    next() {
      const order = groupTabs(tabs).flatMap(section => section.items);
      const i = order.findIndex(t => lastWaiting.current ? t.key === lastWaiting.current : t.id === current);
      for (let step = 1; step <= order.length; step++) {
        const target = order[(i + step) % order.length];
        if (!isWaiting(target)) continue;
        lastWaiting.current = target.key;
        open(target.id);
        return;
      }
    },
  } : undefined;
  return { prefs, change, records, signals, highlights, open, toast, waiting, tasks, sessionKilled, keepAlive,
    health: monitor.health, configure: monitor.configure, retry: monitor.retry,
    readAll: () => readNotices(), clear: () => { setRecords([]); setToast(undefined); },
    enableAndroid(enabled: boolean) {
      if (import.meta.env.MODE !== 'android') return;
      if (practicing) { change({ android: enabled }); return; }
      if (!enabled) { change({ android: false }); return; }
      if (window.nohopAlerts?.enabled()) change({ android: true });
      else if (!window.nohopAlerts?.request()) report('请在 Android 系统设置中允许此应用发送通知');
    },
    test: (id: string) => receive(id, 'terminal', 'test') };
}
