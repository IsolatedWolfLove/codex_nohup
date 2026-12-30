import { useEffect, useRef, useState } from 'react';
import type { ConnectionInfo } from '../../shared/contracts';
import { desktop } from './desktop-api';
import { practicing } from './guide/events';
import type { OpenTerminal, ServerConnection } from './use-workspace';
import { groupTabs, tabLabel } from './workspace';
import { activity, activityLabel, toolNames, preferences, prefKey, shouldAlert, type Activity, type Phase, type Preferences, type Tool } from './activity';

type Notice = { key: string; id: string; title: string; body: string; at: number; unread: boolean; highlight?: Activity };
export const monitorKey = (server: ServerConnection) => 'nohop.ai.enabled.' + JSON.stringify([
  server.input.connectionId, server.info?.host, server.input.port, server.input.username,
]);

export function useActivity(servers: ServerConnection[], tabs: OpenTerminal[], current: string | undefined,
  visit: (tab: OpenTerminal, target?: number) => void, report: (message: string) => void) {
  const [prefs, setPrefs] = useState(preferences);
  const [records, setRecords] = useState<Notice[]>([]);
  const [signals, setSignals] = useState<Record<string, Activity>>({});
  const [toast, setToast] = useState<Notice>();
  const [flash, setFlash] = useState<Activity>();
  const states = useRef<Record<string, Activity>>({});
  const lastAlert = useRef(new Map<string, number>());
  const monitored = useRef(new Set<ConnectionInfo>());
  const detachedFocus = useRef('');
  const lastWaiting = useRef<string>(undefined);
  useEffect(() => { lastWaiting.current = undefined; }, [current]);
  const live = useRef({ servers, tabs, current, visit, report, prefs });
  live.current = { servers, tabs, current, visit, report, prefs };
  const change = (patch: Partial<Preferences>) => {
    const next = { ...live.current.prefs, ...patch };
    setPrefs(next);
    try { localStorage.setItem(prefKey, JSON.stringify(next)); } catch { report('通知设置仅在本次运行中生效'); }
  };
  useEffect(() => {
    // Only restore listeners explicitly enabled for this connection on this device.
    const seen = monitored.current;
    for (const info of seen) if (!servers.some(s => s.info === info)) seen.delete(info);
    for (const server of servers) {
      if (server.info?.platform !== 'linux' || seen.has(server.info)) continue;
      seen.add(server.info);
      try { if (localStorage.getItem(monitorKey(server)) !== '1') continue; } catch { continue; }
      void desktop.configureAI(server.input.connectionId, 'sync', '', '').then(items => {
        const problem = items.find(item => item.updateError);
        if (problem) report(toolNames[problem.tool] + ' · ' + problem.updateError);
      }).catch(e => report('恢复 AI 通知失败 · ' + String(e)));
    }
  }, [servers, report]);

  const previousTabs = useRef(tabs);
  useEffect(() => {
    // A sleeping tab keeps its notification route until the new PTY opens.
    const resumed = new Map<string, string>();
    for (const old of previousTabs.current) {
      if (!old.parked) continue;
      const tab = tabs.find(t => t.key === old.key && t.connectionId === old.connectionId && t.name === old.name);
      if (!tab?.id || tab.parked || tab.id === old.id) continue;
      resumed.set(old.id, tab.id);
      if (states.current[old.id] && !states.current[tab.id]) states.current[tab.id] = states.current[old.id];
    }
    previousTabs.current = tabs;
    if (resumed.size) {
      const move = (notice: Notice) => resumed.has(notice.id) ? { ...notice, id: resumed.get(notice.id)! } : notice;
      setRecords(list => list.map(move));
      setToast(value => value && move(value));
    }
    const ids = new Set(tabs.map(tab => tab.id));
    for (const id of Object.keys(states.current)) if (!ids.has(id)) {
      delete states.current[id];
      lastAlert.current.delete(id);
    }
    setSignals({ ...states.current });
  }, [tabs]);
  useEffect(() => {
    const read = () => {
      if (!document.hasFocus() || !current) return;
      setRecords(list => list.map(n => n.id === current ? { ...n, unread: false } : n));
      setToast(n => n?.id === current ? undefined : n);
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
    const tab = live.current.tabs.find(t => t.id && t.id === id);
    setToast(undefined);
    setRecords(list => list.map(n => n.id === id ? { ...n, unread: false } : n));
    if (tab) live.current.visit(tab, target);
    else live.current.report('该终端已关闭或重新连接');
  }
  function receive(id: string, tool: Tool, phase: Phase | 'idle') {
    const { tabs, servers, current, prefs, report } = live.current;
    const tab = tabs.find(t => t.id && t.id === id);
    if (!tab || tab.ended || (tool === 'terminal' && phase !== 'test' && !prefs.terminal)) return;
    const now = Date.now();
    const prev = states.current[id];
    if (phase === 'idle') {
      if (tool === 'codex' && prev?.tool === tool && prev.phase === 'running') {
        delete states.current[id];
        setSignals({ ...states.current });
      }
      return;
    }
    // OSC 9;4 is generic progress metadata. Only Codex's own prompt signal
    // can put a tracked Codex turn into the waiting state.
    if (tool === 'terminal' && phase === 'waiting' && prev?.tool === 'codex') return;
    // Structured waiting signals can supplement an agy turn. Plain bells
    // and test notifications never change the state of an active task.
    const progress = tool === 'terminal' && (phase === 'waiting' || phase === 'failed');
    const owner = progress && prev?.tool === 'agy' && ['running', 'background', 'waiting'].includes(prev.phase) ? 'agy' : tool;
    const event = activity(prev, owner, phase, now);
    if (!event) return;
    if (phase !== 'test' && (tool !== 'terminal' || progress)) {
      states.current[id] = event;
      setSignals({ ...states.current });
    }
    if (['running', 'background', 'cancelled'].includes(phase)) return;
    const focused = (current === id && document.hasFocus() && document.visibilityState === 'visible') || detachedFocus.current === id;
    const input = servers.find(s => s.input.connectionId === tab.connectionId)?.input;
    const title = (input?.alias || input?.host || 'Nohop Codex') + ' · ' + tabLabel(tab);
    if (phase !== 'test' && now - (lastAlert.current.get(id) ?? 0) < 2000 && tool === 'terminal') return;
    lastAlert.current.set(id, now);
    // Show a brief in-place status change even when popups are background-only.
    const highlight = (phase === 'done' || phase === 'waiting') && shouldAlert(event, prefs, tab.key, false) ? event : undefined;
    if (focused && highlight) setFlash(highlight);
    const notice = { id, key: tab.key, title, body: activityLabel(event), at: now, unread: !focused, highlight };
    setRecords(list => [notice, ...list].slice(0, 50));
    if (!shouldAlert(event, prefs, tab.key, focused)) return;
    setToast(notice);
    if (practicing) return;
    if (import.meta.env.MODE !== 'android') {
      void desktop.notifyTerminal(id, title, notice.body, prefs.sound).catch(() => report('系统通知不可用，已保留应用内提醒'));
    } else if (prefs.android && !window.nohopAlerts?.show(id, title, notice.body)) {
      report('请检查 Android 系统的通知权限，已保留应用内提醒');
    }
  }
  useEffect(() => {
    const off = desktop.onTerminalEvent(event => {
      if (event.type === 'ai') receive(event.terminalId, event.tool, event.phase);
      if (event.type === 'ai-offline' || event.type === 'disconnected' || event.type === 'exit') {
        for (const tab of live.current.tabs) {
          if (event.type === 'exit' ? tab.id === event.terminalId : tab.connectionId === event.connectionId) delete states.current[tab.id];
        }
        setSignals({ ...states.current });
        if (event.type === 'ai-offline') live.current.report('AI 通知连接中断，请在 AI 工具集成中重新检测');
      }
    });
    const click = window.runtime.EventsOn('ai:open', (id: string) => open(id));
    const permission = window.runtime.EventsOn('ai:permission', (allowed: boolean) => {
      change({ android: allowed === true });
      if (!allowed) live.current.report('未授予通知权限，仍可查看应用内提醒');
    });
    const channel = practicing || typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('nohop:activity');
    if (channel) channel.onmessage = ({ data }) => {
      if (data.phase) receive(data.id, 'terminal', data.phase);
      else if (data.focused) {
        detachedFocus.current = data.id;
        setRecords(list => list.map(n => n.id === data.id ? { ...n, unread: false } : n));
      } else if (detachedFocus.current === data.id) detachedFocus.current = '';
    };
    return () => { off(); click(); permission(); channel?.close(); };
  }, []);
  const highlights = new Map<string, Activity>();
  for (const { id, key, unread, highlight } of records) {
    // An unread notice may belong to an earlier turn or a disconnected terminal.
    if (highlight && signals[id] === highlight && (unread || highlight === flash) && !prefs.quiet && !prefs.muted.includes(key)) {
      highlights.set(id, highlight);
    }
  }
  // A read alert can still require input. Count live AI states, not notices.
  function isWaiting(tab: OpenTerminal) {
    const event = signals[tab.id];
    return !!tab.id && !tab.ended && event?.phase === 'waiting' && event.tool !== 'terminal';
  }
  const count = tabs.filter(isWaiting).length;
  const waiting = count ? {
    count,
    next() {
      // Keep the cursor in tab order even after resolving the current prompt.
      // An independent window can receive focus without changing current.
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
  return { prefs, change, records, signals, highlights, open, toast, waiting, clear: () => setRecords([]),
    enableAndroid(enabled: boolean) {
      if (import.meta.env.MODE !== 'android') return;
      if (practicing) { change({ android: enabled }); return; }
      if (!enabled) { change({ android: false }); return; }
      if (window.nohopAlerts?.enabled()) change({ android: true });
      else if (!window.nohopAlerts?.request()) report('请在 Android 系统设置中允许此应用发送通知');
    },
    test: (id: string) => receive(id, 'terminal', 'test') };
}
