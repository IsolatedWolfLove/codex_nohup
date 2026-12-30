import type { ReactNode } from 'react';
import { FolderPlus, LogOut, Plus, RefreshCw, Server, SquareTerminal, Trash2, X } from 'lucide-react';
import type { ConnectInput, PersistentSession, SessionBackend } from '../../shared/contracts';
import type { OpenTerminal, ServerConnection } from './use-workspace';
import { activityKey, activityLabel, phaseNames, toolNames, type Activity, type SessionActivity } from './activity';
import { StaleBadge, WorkingBadge } from './ActivityPanel';
import { Latency } from './LatencyIndicator';
import { groupTabs, tabLabel } from './workspace';
import { SessionGrip } from './SessionGrip';
import { moveSession } from './session-order';
import { GroupButton, type Conversation } from './TabEditor';

interface SidebarProps {
  progress?: ReactNode;
  servers: ServerConnection[];
  sessions: (PersistentSession & Conversation)[];
  grouping?: { collapsed: string[]; toggle: (name: string) => void; edit: () => void };
  terminals: OpenTerminal[];
  highlights: ReadonlyMap<string, Activity>;
  signals: Readonly<Record<string, SessionActivity>>;
  selected: string | null;
  activeName?: string;
  backend?: SessionBackend;
  local?: boolean;
  reorder?: (names: string[]) => void;
  refreshing: boolean;
  canCreate: boolean;
  inert: boolean;
  selectServer: (id: string) => void;
  close: () => void;
  onConnect: () => void;
  disconnect: () => void;
  retry: (input: ConnectInput) => void;
  refresh: () => void;
  create: () => void;
  open: (name: string) => void;
  kill: (name: string) => void;
}

function highlightBorder(event: Activity) {
  return <span key={event.at} className={`session-highlight ${event.phase}`} aria-hidden="true"/>;
}

// A summary row shows pending input first, then the most recent event.
function priorityHighlight(previous: Activity | undefined, next: Activity | undefined) {
  if (!previous || !next) return next ?? previous;
  if (next.phase === previous.phase) return next.at > previous.at ? next : previous;
  return next.phase === 'waiting' ? next : previous;
}

export function WorkspaceSidebar({ progress, servers, sessions, terminals, highlights, signals, selected, activeName, backend,
  local, refreshing, canCreate, inert, selectServer, close, onConnect, disconnect, retry, refresh,
  create, open, kill, grouping, reorder }: SidebarProps) {
  const tabsByName = new Map(terminals.filter(t => t.connectionId === selected).map(t => [t.name, t]));
  const offline = servers.some(s => s.input.connectionId === selected && !s.info);
  const listed = offline ? [...tabsByName.values()].map(t => ({ name: t.name, label: t.label, group: t.group,
    backend: t.backend as SessionBackend, attached: false })) : sessions;
  const idFor = (session: PersistentSession) => activityKey({ ...session, connectionId: selected ?? '' });
  const working = (session: PersistentSession) => {
    const signal = signals[idFor(session)];
    return signal && !signal.stale && signal.tool !== 'terminal' && (signal.phase === 'running' || signal.phase === 'background') ? signal : undefined;
  };
  const serverWorking = new Map<string, number>();
  const serverStale = new Map<string, number>();
  const serverHighlights = new Map<string, Activity>();
  for (const [id, signal] of Object.entries(signals)) {
    const host = signal.connectionId;
    if (signal.stale) serverStale.set(host, (serverStale.get(host) ?? 0) + 1);
    if (host === selected || signal.stale) continue;
    if (signal.tool !== 'terminal' && (signal.phase === 'running' || signal.phase === 'background')) {
      serverWorking.set(host, (serverWorking.get(host) ?? 0) + 1);
    }
    const event = priorityHighlight(serverHighlights.get(host), highlights.get(id));
    if (event) serverHighlights.set(host, event);
  }
  const sections = groupTabs<SidebarProps['sessions'][number]>(listed);
  const grip = (label: string, group?: string) => !offline && reorder && <SessionGrip label={label}
    move={(from, to) => reorder(moveSession(sections, group, from, to))}/>;
  return <aside inert={inert || undefined}>
    <header className="side-heading">
      <h2>服务器 <span className="count">{servers.length}</span></h2>
      <button className="secondary" onClick={onConnect}><Plus size={15}/>连接</button>
      <button className="icon mobile-menu" aria-label="收起侧栏" onClick={close}><X size={17}/></button>
    </header>
    <div className="server-list">{progress}{servers.map(s => {
      const current = selected === s.input.connectionId;
      const highlight = serverHighlights.get(s.input.connectionId);
      const running = serverWorking.get(s.input.connectionId);
      const stale = serverStale.get(s.input.connectionId);
      return <div className={`server-row ${current ? 'selected' : ''}`} key={s.input.connectionId}>
        {highlight && highlightBorder(highlight)}
        <button className="row-main" aria-pressed={current} title={highlight && activityLabel(highlight)} onClick={() => selectServer(s.input.connectionId)}>
          <span className="server-icon">{s.input.local ? <SquareTerminal size={18}/> : <Server size={18}/>}<i className={s.info ? 'online' : ''}/></span>
          <span><strong>{s.input.alias || s.input.host}</strong><small>{s.info ? `${s.info.platform === 'linux' ? 'Linux' : 'Windows'} · ${s.info.backend}` : s.status}
            {s.info && !s.input.local && <Latency id={s.input.connectionId}/>}</small></span>
          {running && <WorkingBadge label={`${running} 个会话的 AI 正在工作`}/>}
          {stale && <StaleBadge label={stale + ' 个会话的 AI 状态待校准'}/>}
        </button>
        {!s.info && <button className="icon" title="重试连接" aria-label="重试连接" onClick={() => retry(s.input)}><RefreshCw size={15}/></button>}
        {current && <button className="icon danger" title="断开连接" aria-label="断开连接" onClick={disconnect}><LogOut size={16}/></button>}
      </div>;
    })}</div>
    <div className="session-heading">
      <h2>{local ? '本机会话' : '远端会话'} <span className="count">{listed.length}</span></h2>
      {grouping && <button className="session-group-edit" title="对话分组" aria-label="对话分组"
        disabled={!sessions.length || !backend || refreshing} onClick={grouping.edit}><FolderPlus size={15}/>分组</button>}
      <button className="icon" title="刷新会话" aria-label="刷新会话" disabled={!backend || refreshing} onClick={refresh}><RefreshCw className={refreshing ? 'spin' : ''} size={15}/></button>
    </div>
    {backend === 'none' && <p className="backend-warning">未安装 tmux 或 screen，请安装后重新连接。</p>}
    <div className="session-list" key={selected}>{sections.map(({ name, items }) => {
      const folded = !!name && !!grouping?.collapsed.includes(name);
      const current = items.find(s => s.name === activeName);
      const groupHighlight = folded && items.reduce<Activity | undefined>((previous, item) => {
        return priorityHighlight(previous, highlights.get(idFor(item)));
      }, undefined);
      return <div key={name ? 'group:' + name : 'single:' + items[0].name} className={name ? 'session-group' : undefined}>
        {groupHighlight && highlightBorder(groupHighlight)}
        {name && grouping && <div className="session-group-title">
          {sections.length > 1 && grip(name)}
          <GroupButton name={name} count={items.length} collapsed={folded}
          current={folded && current ? current.label || current.name : undefined} waiting={folded && items.some(s => s.waiting)}
          working={folded ? items.filter(working).length : 0}
          stale={folded ? items.filter(s => signals[idFor(s)]?.stale).length : 0}
          toggle={() => grouping.toggle(name)}/></div>}
        {!folded && items.map(session => {
          const current = activeName === session.name;
          const tab = tabsByName.get(session.name);
          const id = idFor(session);
          const highlight = highlights.get(id);
          const running = working(session);
          const stale = signals[id]?.stale && signals[id];
          const status = stale || highlight || running;
          const details = [
            stale ? phaseNames[stale.phase] : running ? toolNames[running.tool] : highlight && phaseNames[highlight.phase],
            (tab?.label || session.label) && session.name, offline ? '等待重连' : tab?.parked ? '休眠 · 点击恢复' : session.attached ? '已连接' : '可恢复',
            session.windows && (!running || session.windows > 1) && `${session.windows} 窗口`,
          ].filter(Boolean).join(' · ');
          return <div className={`session-card ${current ? 'selected' : ''}`} key={session.name}>
            {highlight && highlightBorder(highlight)}
            {(name ? items.length : sections.length) > 1 && grip(tabLabel(tab ?? session), name)}
            <button data-guide="session" className="row-main" aria-current={current} disabled={offline} title={status && activityLabel(status)} onClick={() => open(session.name)}>
              <SquareTerminal size={17}/><span><strong>{tabLabel(tab ?? session)}</strong><small>{details}</small></span>
              {running && <WorkingBadge label={activityLabel(running)}/>}
              {stale && <StaleBadge label={activityLabel(stale)}/>}
            </button>
            {!offline && <button className="icon danger" title="终止会话和其中的进程" aria-label={`终止会话 ${session.name}`} onClick={() => void kill(session.name)}><Trash2 size={15}/></button>}
          </div>;
        })}
      </div>;
    })}{!listed.length && <p className="empty">{offline ? '等待服务器重连…' : refreshing ? '正在读取会话…' : '还没有持久会话'}</p>}</div>
    <footer>
      {local && backend === 'local' && <p className="local-session-note">关闭标签后继续运行。断开本机或退出应用会结束会话。</p>}
      <button className="primary" disabled={!canCreate} title="Ctrl+Shift+T" onClick={() => create()}><Plus size={17}/>新建会话<kbd>Ctrl ⇧ T</kbd></button>
    </footer>
  </aside>;
}
