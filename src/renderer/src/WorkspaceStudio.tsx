import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, Columns2, Eye, EyeOff, Layers, LayoutGrid, Network, Plus, Rows2, SquareTerminal, Trash2 } from 'lucide-react';
import { Dialog } from './TerminalTools';
import { guideAction } from './guide/events';
import { usePracticeFields } from './guide/fields';
import { trackLight } from './button-effects';
import type { OpenTerminal, ServerConnection, useWorkspace } from './use-workspace';
import { activityKey, activityLabel, type Activity } from './activity';
import { leaves, type PaneView } from './panes';
import { tabLabel } from './workspace';
import { mergePreset, readPresets, snapshot, writePresets, type Preset } from './workspace-presets';
import { previewLines } from './terminal-previews';
import { Latency } from './LatencyIndicator';
import { HostMap } from './HostMap';
import './studio.css';

export type StudioPage = 'tabs' | 'map' | 'layouts';
type Props = Pick<ReturnType<typeof useWorkspace>, 'servers' | 'terminals' | 'selected' | 'view' | 'unopened' | 'collapsedGroups' | 'applyPreset'> & {
  initial: StudioPage;
  detached: Set<string>;
  signals: Record<string, Activity>;
  close: () => void;
  visit: (tab: OpenTerminal) => void;
  arrange: (view: PaneView) => void;
  selectHost: (id: string) => void;
  connectHost: (alias: string) => void;
  pending: boolean;
};

const hideKey = 'nohop.preview.hidden';
function revealSession() {
  if (document.documentElement.matches('[data-still], [data-busy]') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  requestAnimationFrame(() => {
    document.querySelector('.terminal-pane.visible.focused')?.animate([
      { opacity: .65, transform: 'scale(.975)' }, { opacity: 1, transform: 'scale(1)' },
    ], { duration: 175, easing: 'ease-out' });
  });
}

function SessionCard({ tab, host, signal, hidden, selected, disabled, choose, pair }: {
  tab: OpenTerminal; host?: ServerConnection; signal?: Activity; hidden: boolean; selected: boolean; disabled: boolean;
  choose: () => void; pair: (first: string) => void;
}) {
  const [preview, setPreview] = useState('');
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (hidden || !tab.id) { setPreview(''); return; }
    const refresh = () => { if (!document.hidden) setPreview(previewLines(tab.id)); };
    refresh();
    const timer = window.setInterval(refresh, 1500);
    return () => window.clearInterval(timer);
  }, [tab.id, hidden]);
  const match = hidden ? undefined : Array.from(preview.matchAll(/(?:epoch|step)\s*[:=]?\s*(\d+)\s*\/\s*(\d+)|\b(\d{1,3}(?:\.\d+)?)%/ig)).at(-1);
  const progress = match?.[0];
  const ratio = match && (match[3] ? Number(match[3]) / 100 : Number(match[1]) / Number(match[2]));
  const warning = !hidden && /\b(error|failed|exception|fatal)\b|报错|失败/i.test(preview);
  const state = signal ? activityLabel(signal) : tab.restoreError ? '恢复失败' : !tab.id ? '恢复中'
    : tab.parked ? '休眠' : disabled ? '独立窗口' : warning ? '检测到错误' : progress || '已连接';
  const tone = signal?.stale ? 'idle' : signal?.phase ?? (warning || tab.restoreError ? 'failed' : progress ? 'running' : 'idle');
  return <button className={'studio-card' + (over ? ' over' : '')} draggable={!disabled} aria-pressed={selected}
    data-tone={tone} onPointerMove={trackLight} onClick={choose} onDragStart={e => {
      e.dataTransfer.setData('application/x-nohop-tab', tab.key); e.dataTransfer.effectAllowed = 'move';
    }} onDragOver={e => {
      if (disabled || !e.dataTransfer.types.includes('application/x-nohop-tab')) return;
      e.preventDefault(); setOver(true);
    }} onDragLeave={() => setOver(false)} onDrop={e => {
      e.preventDefault(); setOver(false);
      if (!disabled) pair(e.dataTransfer.getData('application/x-nohop-tab'));
    }}>
    <span className="studio-cap"><SquareTerminal size={18}/><strong>{tabLabel(tab)}</strong>
      <small>{host?.input.alias || host?.input.host}</small>{selected ? <Check size={17}/> : <ArrowUpRight size={15}/>}</span>
    <code>{hidden ? '预览已隐藏' : tab.restoreError || preview || (tab.id ? '等待终端输出…' : '正在恢复会话…')}</code>
    <span className="studio-state"><i/>{state}
      {state === progress && ratio !== undefined && ratio <= 1 && <span className="studio-meter" aria-hidden="true">
        <span style={{ width: ratio * 100 + '%' }}/>
      </span>}
      {host?.info && !host.input.local && <Latency id={tab.connectionId}/>}</span>
  </button>;
}

function Overview(props: Props) {
  const { servers, terminals, signals, detached, visit, arrange } = props;
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(hideKey) === '1'; } catch { return false; } });
  const [axis, setAxis] = useState<'columns' | 'rows'>(() => window.innerWidth < 720 ? 'rows' : 'columns');
  const [choosing, setChoosing] = useState(false);
  const [attention, filter] = useState(false);
  const filtered = attention ? terminals.filter(t => t.restoreError || ['attention','failed','waiting'].includes(signals[activityKey(t)]?.phase)) : terminals;
  const [first, pick] = useState<string>();
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(filtered.length / 8));
  const offset = Math.min(page, pages - 1) * 8;
  function pair(a: string, b: string) {
    if (a === b || ![a, b].every(key => !detached.has(key) && terminals.some(t => t.key === key))) return;
    arrange({ root: { axis, children: [{ id: 0, key: a }, { id: 1, key: b }] }, focus: 0 });
    guideAction('paired');
    revealSession();
  }
  return <>
    <div className="studio-options">
      <button className="icon" aria-label={hidden ? '显示预览' : '隐藏预览'} title={hidden ? '显示预览' : '隐藏预览'} onClick={() => {
        setHidden(!hidden); try { localStorage.setItem(hideKey, hidden ? '0' : '1'); } catch { /* session only */ }
      }}>{hidden ? <EyeOff size={17}/> : <Eye size={17}/>}</button>
      <span>{first ? '再选一个' : choosing ? '选择两个' : terminals.length + ' 个会话'}</span>
      <button className="secondary" aria-label="切换分屏方向" onClick={() => setAxis(axis === 'rows' ? 'columns' : 'rows')}>
        {axis === 'columns' ? <><Columns2 size={15}/>左右</> : <><Rows2 size={15}/>上下</>}</button>
      <button className="primary" disabled={!choosing && filtered.filter(t => !detached.has(t.key)).length < 2} onClick={() => { pick(undefined); setChoosing(!choosing); }}>
        {choosing ? '取消' : '分屏'}</button>
    </div>
    <label className="needs-attention"><input type="checkbox" checked={attention} onChange={e => {
      filter(e.target.checked); setPage(0); pick(undefined);
    }}/>只看需要我处理的会话{attention && ' · ' + filtered.length}</label>
    {attention && !filtered.length && <p>目前没有需要处理的会话。</p>}
    <div className="studio-grid">{filtered.slice(offset, offset + 8).map(tab =>
      <SessionCard key={tab.key} tab={tab} host={servers.find(s => s.input.connectionId === tab.connectionId)}
        signal={signals[activityKey(tab)]} hidden={hidden} selected={first === tab.key} disabled={detached.has(tab.key)}
        pair={a => pair(a, tab.key)} choose={() => {
          if (!choosing) { visit(tab); if (!detached.has(tab.key)) revealSession(); }
          else if (!detached.has(tab.key)) {
            if (first && first !== tab.key) pair(first, tab.key);
            else pick(first ? undefined : tab.key);
          }
        }}/>)}</div>
    {pages > 1 && <div className="studio-options"><button disabled={!offset} onClick={() => setPage(offset / 8 - 1)}>上一页</button>
      {offset / 8 + 1} / {pages}<button disabled={offset / 8 + 1 === pages} onClick={() => setPage(offset / 8 + 1)}>下一页</button></div>}
    <p>{!terminals.length ? '打开会话后可在这里预览和分屏。' : '点卡片进入会话。拖到另一张卡片上，或点「分屏」选两张。其他标签会保留。'}</p>
  </>;
}

function Layouts(props: Props) {
  const [entries, setEntries] = useState(readPresets);
  const { layout } = usePracticeFields();
  const [name, rename] = useState(entries.length ? '' : layout ?? '');
  const [error, report] = useState('');
  const [removing, remove] = useState<string>();
  function persist(next: Preset[]) {
    try {
      writePresets(next);
      if (next.length > entries.length) guideAction('snapshot');
      setEntries(next); report(''); rename(''); remove(undefined);
    }
    catch { report('本地存储不可用，快照未保存'); }
  }
  return <>
    {!!props.servers.length && <form className="studio-options" onSubmit={e => {
      e.preventDefault();
      const label = name.trim();
      if (!label) return;
      if (entries.some(item => item.name === label)) { report('快照已存在，请换一个名称'); return; }
      const saved = snapshot(props.servers, props.terminals, props.view, props.selected, props.collapsedGroups, props.unopened);
      persist([{ name: label, saved, at: Date.now() }, ...entries]);
    }}>
      <input aria-label="快照名称" value={name} placeholder="快照名称，如 训练与日志" maxLength={48} onChange={e => rename(e.target.value)}/>
      <button className="primary" disabled={!name.trim()}><Plus size={15}/>保存快照</button>
    </form>}
    {error && <p className="message" role="alert">{error}</p>}
    {props.pending && <p>请等待手动连接完成后再恢复快照。</p>}
    {!entries.length && <p className="empty">暂无快照。连接后可保存主机、会话和分屏布局。</p>}
    {entries.map(({ name, saved, at }) => <div className="studio-layout" key={name}>
      <div><strong>{name}</strong><small>{saved.servers.map(s => s.alias || s.host).join(' · ')}</small>
        <small>{saved.tabs.length} 个会话 · {leaves(saved.view.root).length} 屏 · {new Date(at).toLocaleDateString()}</small></div>
      {removing === name ? <>
        <button onClick={() => remove(undefined)}>取消</button>
        <button className="secondary" onClick={() => persist(entries.filter(entry => entry.name !== name))}>确认删除</button>
      </> : <>
        <button data-guide="restore" className="secondary" disabled={props.pending} onClick={() => {
          props.applyPreset(mergePreset(saved, props.servers, props.terminals));
        }}>恢复</button>
        <button className="icon" aria-label={'删除快照 ' + name} onClick={() => remove(name)}><Trash2 size={16}/></button>
      </>}
    </div>)}
    <p>恢复会重连缺少的主机，重新挂接仍存在的会话。现有标签会保留。快照只保存在本机，不包含口令或终端输出。</p>
  </>;
}

export function WorkspaceStudio(props: Props) {
  const [page, choose] = useState(props.initial);
  return <Dialog title="工作区" className="workspace-studio" close={props.close} focusInput={false}>
    <nav>{([['tabs', '会话总览', LayoutGrid], ['map', '服务器星图', Network], ['layouts', '工作区快照', Layers]] as const)
      .map(([key, label, Icon]) => <button key={key} data-guide={key} aria-pressed={page === key} onClick={() => choose(key)}><Icon size={16}/>{label}</button>)}</nav>
    {page === 'tabs' ? <Overview {...props}/> : page === 'map' ? <HostMap servers={props.servers} selectHost={props.selectHost}
      connectHost={props.connectHost}/> : <Layouts {...props}/>}
  </Dialog>;
}
