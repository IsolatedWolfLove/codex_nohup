import { useEffect, useRef, useState } from 'react';
import type { AIHealth, AIIntegration, AIIssue, AITool, ConnectionInfo } from '../../shared/contracts';
import { toolNames } from './activity';
import { legacyMonitorKey, monitorKey } from './ai-history';
import { connectionHandle } from './connection-handle';
import { desktop } from './desktop-api';
import { errorMessage } from './error-message';
import type { ServerConnection } from './use-workspace';

export const hookIssues: Record<AIIssue, string> = {
  missing: '通知脚本缺失，请在「工具集成」修复', modified: '脚本与此客户端版本不一致，请在「工具集成」检查并修复', outdated: '通知脚本需要更新，请打开「工具集成」',
  config: '工具配置不可读', rules: '通知规则缺失或已更改', storage: '离线记录读写异常，请检查目录权限和磁盘',
  runtime: '上次 Hook 执行异常，请检查 CLI 和脚本',
};
export type HookHealth = {
  connectionId: string; server: string; checkedAt: number; problem?: string; disconnected?: boolean;
};
type Monitor = {
  enabled: boolean; timer?: number; revision: number; issues: AIHealth;
};
type Action = Parameters<typeof desktop.configureAI>[1];

function preference(s: ServerConnection) {
  try { return localStorage.getItem(monitorKey(s)) ?? localStorage.getItem(legacyMonitorKey(s)); }
  catch { return null; }
}

export function useAIMonitor(servers: ServerConnection[], report: (message: string) => void,
  removed: (connectionId: string, tool: AITool) => void, unhealthy: (connectionId: string, faults?: AIHealth) => void) {
  const entries = useRef(new Map<ConnectionInfo, Monitor>());
  const live = useRef({ servers, report, removed, unhealthy });
  live.current = { servers, report, removed, unhealthy };
  const [health, setHealth] = useState<Record<string, HookHealth>>({});
  function remember(server: ServerConnection, enabled: boolean) {
    try {
      if (enabled) localStorage.setItem(monitorKey(server), '1');
      else localStorage.removeItem(monitorKey(server));
      if (legacyMonitorKey(server) !== monitorKey(server)) localStorage.removeItem(legacyMonitorKey(server));
    } catch { live.current.report('通知监听设置仅在本次运行中生效'); }
  }
  function publish(server: ServerConnection, entry: Monitor, error?: string, disconnected = false) {
    const { connectionId, alias, host } = server.input;
    const problem = error || (Object.keys(entry.issues) as AITool[]).flatMap(tool => {
      const issue = entry.issues[tool];
      return issue && issue !== 'ok' ? [toolNames[tool] + ' · ' + hookIssues[issue]] : [];
    }).join('，');
    if (problem) live.current.unhealthy(connectionId, disconnected ? undefined : entry.issues);
    const value = { connectionId, server: alias || host, checkedAt: Date.now(), problem, disconnected };
    setHealth(old => {
      const next = { ...old };
      if (entry.enabled || problem) next[connectionId] = value;
      else delete next[connectionId];
      return next;
    });
  }
  function schedule(info: ConnectionInfo, entry: Monitor, attempt: number) {
    if (!entry.enabled || entry.timer !== undefined) return;
    const delay = [1, 3, 9, 30][attempt] ?? 60;
    entry.timer = window.setTimeout(() => {
      entry.timer = undefined;
      const server = live.current.servers.find(s => s.info === info);
      if (server && entries.current.get(info) === entry) void configure(server, 'probe', '', '', attempt + 1).catch(() => {});
    }, delay * 1000);
  }
  async function configure(server: ServerConnection, action: Action, tool: AITool | '' = '', session = '', attempt = 0) {
    const info = server.info;
    if (!info || info.platform !== 'linux') return [];
    const id = server.input.connectionId;
    const entry: Monitor = entries.current.get(info) ?? { enabled: preference(server) === '1', revision: 0, issues: {} };
    entries.current.set(info, entry);
    window.clearTimeout(entry.timer);
    entry.timer = undefined;
    const revision = ++entry.revision;
    const current = () => entries.current.get(info) === entry && entry.revision === revision;
    let items: AIIntegration[];
    try {
      items = await desktop.configureAI(connectionHandle(id, info.instanceId), action, tool, session);
    } catch (e) {
      if (current() && (entry.enabled || action === 'install' || action === 'repair')) {
        publish(server, entry, '监听异常 · ' + errorMessage(e));
        schedule(info, entry, attempt);
      }
      throw e;
    }
    if (!current()) return items;
    const enabled = items.filter(i => i.enabled);
    if (action === 'discover' && !enabled.length) return items;
    entry.issues = Object.fromEntries(items.filter(i => i.enabled || i.error).map(i => [i.tool, i.issue || (i.error ? 'config' : 'ok')]));
    if (!enabled.length && entry.enabled && action !== 'remove') {
      publish(server, entry, '找不到已启用的 Hook，请检查配置');
      schedule(info, entry, 4);
      return items;
    }
    entry.enabled = !!enabled.length;
    remember(server, entry.enabled);
    if (action === 'remove' && tool) live.current.removed(id, tool);
    const failed = enabled.find(i => i.updateError);
    publish(server, entry, failed && toolNames[failed.tool] + ' · ' + failed.updateError);
    if (enabled.some(i => i.error)) schedule(info, entry, 4);
    return items;
  }
  function offline(server: ServerConnection, disconnected: boolean) {
    const entry = server.info && entries.current.get(server.info);
    if (!entry?.enabled || !server.info) return;
    ++entry.revision;
    publish(server, entry, disconnected ? '连接已中断，等待重连' : '监听已掉线，正在恢复', disconnected);
    if (!disconnected) schedule(server.info, entry, 0);
  }
  function heartbeat(server: ServerConnection, checks: AIHealth) {
    const entry = server.info && entries.current.get(server.info);
    if (!entry) return;
    // A newly installed listener can send its first snapshot before the
    // configure call returns. Keep the opt-in even if it then drops out.
    if (!entry.enabled) remember(server, true);
    entry.enabled = true;
    entry.issues = { ...entry.issues, ...checks };
    publish(server, entry);
  }
  useEffect(() => () => {
    for (const entry of entries.current.values()) window.clearTimeout(entry.timer);
    entries.current.clear();
  }, []);
  useEffect(() => {
    const seen = entries.current;
    for (const [info, entry] of seen) if (!servers.some(s => s.info === info)) {
      window.clearTimeout(entry.timer);
      seen.delete(info);
      // A manual reconnect retires the old client before it can emit a
      // disconnect event. Its last badges are just as uncertain as on EOF.
      const offline = servers.find(s => s.input.connectionId === info.connectionId && !s.info);
      if (offline && entry.enabled) publish(offline, entry, '连接已中断，等待重连', true);
    }
    const keep = new Set(servers.filter(s => !s.info || seen.has(s.info)).map(s => s.input.connectionId));
    setHealth(old => {
      const next = Object.entries(old).filter(([id]) => keep.has(id));
      return next.length === Object.keys(old).length ? old : Object.fromEntries(next);
    });
    for (const server of servers) {
      if (server.info?.platform !== 'linux' || seen.has(server.info)) continue;
      const setting = preference(server);
      const enabled = setting === '1';
      seen.set(server.info, { enabled, revision: 0, issues: {} });
      // Only initial connection may update known unmodified managed scripts.
      if (enabled) void configure(server, 'sync').catch(() => {});
      else if (setting !== '0') void configure(server, 'discover').catch(() => {});
    }
  }, [servers]);
  function retry(connectionId: string) {
    const server = live.current.servers.find(s => s.input.connectionId === connectionId);
    if (server?.info) void configure(server, 'probe').catch(() => {});
  }
  return { health, offline, configure, heartbeat, retry };
}
