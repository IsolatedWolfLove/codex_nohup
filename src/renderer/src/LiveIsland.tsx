import { trackLight } from './button-effects';
import { useLazyView } from './use-lazy-view';
import { haptic } from './feedback';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowDownToLine, ArrowUpDown, ArrowUpFromLine, Bell, Cable, Check, ChevronDown, CircleAlert, Activity, FolderOpen, History,
  Fingerprint, KeyRound, LayoutGrid, Maximize, Network, Search, Server, ShieldCheck, SquareTerminal, Wifi, type LucideIcon } from 'lucide-react';
import { connectionStage } from './connection-progress';
import { bytes } from './DownloadStatus';
import { useLatency } from './latency';
import { inProgress, transferName, type TransferQueue } from './transfers';
import type { ConnectionOutcome, PendingConnection } from './PendingConnections';
import type { useActivity } from './use-activity';
import { IslandAI } from './IslandAI';

const loadStats = () => import('./IslandStats').then(m => m.IslandStats);
function Stats({ id }: { id: string }) {
  const { View } = useLazyView(loadStats);
  return View ? <View id={id}/> : null;
}
const icons = { prepare: KeyRound, dial: Cable, handshake: Network, verify: ShieldCheck, auth: Fingerprint, probe: Server };
const steps = { prepare: '准备', dial: '网络', handshake: '握手', verify: '握手', auth: '认证', probe: '环境' };

type Summary = {
  icon: LucideIcon;
  title: string;
  detail?: string;
  percent?: number;
  tone: 'idle' | 'online' | 'connecting' | 'alert' | 'error' | 'transfer' | 'success';
};
type Props = {
  pending: PendingConnection[];
  outcome?: ConnectionOutcome;
  summary: Summary;
  expandedSummary?: Summary;
  autoExpand?: boolean;
  waiting?: { count: number; next: () => void };
  dropAlert?: (target: number) => void;
  children: (close: () => void, expanded: boolean) => React.ReactNode;
};

function Steps({ attempt }: { attempt: PendingConnection }) {
  const { progress } = attempt;
  const stages = ['准备', ...(progress?.jumps ? ['跳板'] : []), '网络', '握手', '认证', '环境'];
  const active = stages.indexOf(progress?.hop ? '跳板' : steps[progress?.phase ?? 'prepare']);
  return <ol className="island-steps">{stages.map((step, index) =>
    <li key={step} aria-current={index === active ? 'step' : undefined} className={index < active ? 'complete' : undefined}>
      <i/>{index < active && <Check size={12}/>}{step}
    </li>)}</ol>;
}

export function LiveIsland({ pending, outcome, summary, expandedSummary, autoExpand, waiting, dropAlert, children }: Props) {
  const root = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef<number>(undefined);
  const press = useRef<number>(undefined);
  const stopPress = () => window.clearTimeout(press.current);
  useEffect(() => stopPress, []);
  const panel = useId();
  const attempts = pending.filter(attempt => attempt.key !== 'local');
  const latest = attempts.at(-1)?.id;
  const [selected, select] = useState<string>();
  const [expanded, expand] = useState(false);
  const current = attempts.find(item => item.id === selected) ?? attempts.at(-1);
  const close = () => expand(false);
  const drag = useRef<{ x: number; y: number; id: number; drop: (target: number) => void; pane?: HTMLElement }>(undefined);
  const moved = useRef(false);
  function endDrag(commit = false) {
    const pending = drag.current;
    drag.current = undefined;
    pending?.pane?.classList.remove('alert-target');
    root.current?.classList.remove('drag-alert');
    if (commit && pending?.pane?.isConnected && pending.pane.dataset.paneId !== undefined) {
      close();
      pending.drop(Number(pending.pane.dataset.paneId));
    }
  }
  useEffect(() => () => endDrag(), []);
  useEffect(() => { if (!dropAlert) endDrag(); }, [!!dropAlert]);

  useEffect(() => {
    select(undefined);
    if (!latest || !autoExpand) { close(); return; }
    // Don't flash the full stepper on fast handshakes.
    timer.current = window.setTimeout(() => expand(true), 180);
    return () => window.clearTimeout(timer.current);
  }, [latest, autoExpand]);

  useEffect(() => {
    if (!expanded) return;
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) close();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || document.querySelector('dialog[open], .modal-backdrop')) return;
      event.preventDefault();
      event.stopPropagation();
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
      close();
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      window.removeEventListener('keydown', escape, true);
    };
  }, [expanded]);

  const index = current ? attempts.indexOf(current) : -1;
  const status: Summary = current ? {
    icon: icons[current.progress?.phase ?? 'prepare'], title: current.label, detail: connectionStage(current.progress), tone: 'connecting',
  } : outcome && !expanded ? {
    icon: outcome.success ? Check : CircleAlert, title: outcome.label, detail: outcome.success ? '连接成功' : '连接失败',
    tone: outcome.success ? 'success' : 'error',
  } : expanded && expandedSummary ? expandedSummary : summary;
  const { icon: Icon, title, detail, tone, percent } = status;
  const label = (expanded ? '收起' : '展开') + (current ? '连接进度' : '灵动岛');
  const description = [title, detail].filter(Boolean).join(' · ');
  const draggable = !current && dropAlert && (expanded || tone === 'alert');
  return <section ref={root} className={'live-island' + (expanded ? ' expanded' : '') + (current && expanded ? ' connection-progress' : '')}
    data-draggable={!!draggable}
    onPointerDown={e => {
      moved.current = false;
      if (e.isPrimary && !e.button && !expanded && (e.target as Element).closest('.island-toggle')) {
        stopPress();
        press.current = window.setTimeout(() => {
          endDrag(); moved.current = true; expand(true); haptic('select');
        }, 420);
      }
      if (!draggable || e.button !== 0 || !e.isPrimary) return;
      const button = (e.target as Element).closest(expanded ? '.island-notice' : '.island-toggle');
      if (!button) return;
      button.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, drop: dropAlert };
    }}
    onPointerMove={e => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId || (!moved.current && Math.hypot(d.x - e.clientX, d.y - e.clientY) < 9)) return;
      stopPress(); moved.current = true;
      const pane = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.terminal-pane.visible[data-pane-id]') ?? undefined;
      if (pane !== d.pane) {
        d.pane?.classList.remove('alert-target'); d.pane = pane; pane?.classList.add('alert-target');
      }
      e.currentTarget.classList.add('drag-alert');
      e.currentTarget.style.setProperty('--drop-x', e.clientX - window.innerWidth / 2 + 'px');
      e.currentTarget.style.setProperty('--drop-y', e.clientY + 'px');
    }}
    onPointerLeave={stopPress} onContextMenu={e => e.preventDefault()}
    onPointerUp={e => { stopPress(); if (drag.current?.id === e.pointerId) endDrag(true); }}
    onLostPointerCapture={() => endDrag()} onPointerCancel={() => { stopPress(); endDrag(); }}
    onClickCapture={e => { if (moved.current && e.detail) { e.stopPropagation(); moved.current = false; } }}
    data-tone={tone} aria-label="灵动岛" onMouseDown={event => {
      if ((event.target as Element).closest('button')) event.preventDefault();
    }}>
    <div className="island-shell">
      {percent !== undefined && !expanded && <span className="island-meter" aria-hidden="true" style={{ transform: `scaleX(${percent / 100})` }}/>}
      <div className="island-head">
        <button type="button" className="island-toggle" ref={trigger} title={description} aria-label={label}
          aria-controls={panel} aria-describedby={panel + '-status'} aria-expanded={expanded}
          onClick={() => { window.clearTimeout(timer.current); expand(value => !value); }}>
          <span className="island-orb"><Icon key={tone} size={16}/></span>
          <span className="island-text" id={panel + '-status'} role="status" aria-atomic="true"
            aria-live={tone === 'transfer' || tone === 'online' ? 'off' : 'polite'}>
            <strong key={title}>{title}</strong>
            {detail && <span key={current?.progress?.phase}>{detail}</span>}
          </span>
          <span className="island-wave" aria-hidden="true"><i/><i/><i/><i/><i/><i/><i/></span>
          <ChevronDown className="island-arrow" size={14}/>
        </button>
        {waiting && !(expanded && current) && <button type="button" className="island-waiting"
          title="前往下一个等待确认或输入的 AI 会话 (Ctrl+Shift+J)" aria-keyshortcuts="Control+Shift+J" aria-label={waiting.count + ' 个等待确认，前往下一个 AI 会话'}
          onClick={() => { close(); waiting.next(); }}>
          <span>{waiting.count} 个等待确认</span><ChevronDown size={13}/>
        </button>}
        {expanded && current && <>
          {attempts.length > 1 && <button className="island-next" aria-label="查看下一条连接"
            onClick={() => select(attempts[(index + 1) % attempts.length].id)}>{index + 1}/{attempts.length}</button>}
          <button className="island-stop" aria-label="取消当前连接" onClick={current.cancel}>取消</button>
        </>}
      </div>
      <div className="island-fold" id={panel} inert={!expanded} aria-hidden={!expanded}>
        <div>{current ? <Steps attempt={current}/> : children(close, expanded)}</div>
      </div>
    </div>
  </section>;
}

export function WorkspaceIsland({ pending, outcome, server, serverId, session, panes, message, online, queue, transfers, activity, switchSession, connect, overview, focus, files, monitor, logs, recoveredAt, failed }: {
  pending: PendingConnection[]; outcome?: ConnectionOutcome; server: string; serverId?: string; session?: string; panes: number;
  files?: () => void; monitor?: () => void; logs?: () => void; recoveredAt?: number; failed?: boolean;
  message: string; online: boolean; queue: TransferQueue; transfers: () => void;
  activity: { toast?: { id: string; title: string; body: string } } & Pick<ReturnType<typeof useActivity>, 'open'> &
    Partial<Pick<ReturnType<typeof useActivity>, 'tasks' | 'health' | 'retry' | 'waiting'>>;
  switchSession: () => void; connect: () => void; overview?: () => void; focus?: () => void;
}) {
  const [confirmed, confirm] = useState(false);
  useEffect(() => {
    const remaining = (recoveredAt ?? 0) + 1800 - Date.now();
    confirm(remaining > 0);
    if (remaining > 0) {
      const id = window.setTimeout(() => confirm(false), remaining);
      return () => window.clearTimeout(id);
    }
  }, [recoveredAt]);
  const ms = useLatency(serverId ?? '');
  const tasks = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const running = tasks.filter(inProgress);
  const task = running[0];
  const progress = task?.progress;
  const percent = progress?.total ? Math.min(100, Math.floor((progress.transferred ?? 0) * 100 / progress.total)) : undefined;
  const speed = running.reduce((sum, item) => sum + (item.progress?.bytesPerSecond ?? 0), 0);
  const rate = speed > 0 ? bytes(speed) + '/s' : '';
  const fileSpeed = progress?.bytesPerSecond ? bytes(progress.bytesPerSecond) + '/s' : '';
  const { toast } = activity;
  const ai = activity.tasks ?? [];
  const health = Object.values(activity.health ?? {});
  const offline = ai.filter(t => t.offline && t.unread).length;
  const problems = health.filter(item => item.problem).length;
  const working = ai.filter(t => !t.event.stale && (t.event.phase === 'running' || t.event.phase === 'background')).length;
  const aiDetail = offline ? offline + ' 条离线补报' : problems ? problems + ' 台 Hook 异常' : working ? working + ' 个工作中' : '';
  const transferLabel = running.length > 1 ? running.length + ' 项传输' : task?.state === 'cancelling' ? '正在停止'
    : task?.state === 'saving' ? '正在保存' : progress?.stage === 'packing' ? '打包中' : task?.kind === 'upload' ? '上传中' : '下载中';
  const stats = [panes > 1 && panes + ' 分屏', ms !== undefined && ms + ' ms'].filter(Boolean).join(' · ');
  const workspace = { icon: session ? SquareTerminal : Server, title: session || server };
  const summary: Summary = toast ? { icon: Bell, title: toast.title, detail: toast.body, tone: 'alert' }
    : task ? { icon: task.kind === 'upload' ? ArrowUpFromLine : ArrowDownToLine, title: transferLabel,
      detail: running.length === 1 && percent !== undefined ? percent + '%' : rate, tone: 'transfer',
      percent: running.length === 1 ? percent : undefined }
    : confirmed && online && !failed ? { ...workspace, icon: Check, detail: '已连接 · 恢复成功', tone: 'success' }
    : { ...workspace, detail: online && !failed && aiDetail ? aiDetail : message === '已连接' && stats ? stats : message,
      tone: failed ? 'error' : online && !problems ? 'online' : 'alert' };
  return <LiveIsland pending={pending} outcome={outcome} summary={summary} waiting={activity.waiting}
    dropAlert={toast ? slot => activity.open(toast.id, slot) : undefined}
    expandedSummary={{ ...workspace, detail: session ? server : undefined, tone: summary.tone }}>
    {(close, expanded) => <>
      {toast && <button className="island-notice" title="点按前往，拖入终端分屏" onClick={() => { close(); activity.open(toast.id); }}>
        <Bell size={16}/><span>{toast.title} · {toast.body}</span><b>前往</b>
      </button>}
      <div className="island-info"><Wifi size={14}/><span>{message}</span>{stats && <b>{stats}</b>}</div>
      {expanded && <IslandAI tasks={ai} health={health} open={id => { close(); activity.open(id); }} retry={activity.retry}/>}
      {expanded && monitor && serverId && <Stats key={serverId} id={serverId}/>}
      {task && <button className="island-file" onClick={() => { close(); transfers(); }}>
        <span>{transferLabel} · {transferName(task)}</span><b>{[fileSpeed, percent !== undefined && percent + '%'].filter(Boolean).join(' · ')}</b>
        <progress aria-label="当前文件进度" max={100} value={percent}/>
      </button>}
      <div className="island-actions">
        <button onPointerMove={trackLight} onClick={() => { close(); switchSession(); }}><Search size={15}/>切换会话</button>
        <button onPointerMove={trackLight} onClick={() => { close(); connect(); }}><Server size={15}/>连接主机</button>
        <button onPointerMove={trackLight} onClick={() => { close(); transfers(); }}><ArrowUpDown size={15}/>传输中心</button>
      </div>
      {overview && <div className="island-actions">
        <button onPointerMove={trackLight} onClick={() => { close(); overview(); }}><LayoutGrid size={15}/>会话总览</button>
        {files && <button onPointerMove={trackLight} onClick={() => { close(); files(); }}><FolderOpen size={15}/>文件管理</button>}
        {monitor && <button onPointerMove={trackLight} onClick={() => { close(); monitor(); }}><Activity size={15}/>资源监控</button>}
      </div>}
      {logs && <div className="island-actions">
        <button onPointerMove={trackLight} onClick={() => { close(); logs(); }}><History size={15}/>连接记录</button>
        {focus && <button onPointerMove={trackLight} onClick={() => { close(); focus(); }}><Maximize size={15}/>专注模式</button>}
      </div>}
    </>}
  </LiveIsland>;
}
