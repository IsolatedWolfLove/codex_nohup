import { Dialog } from './TerminalTools';
import { usePracticeFields } from './guide/fields';
import { AppearanceSettings, ThemePicker } from './Appearance';
import { trackLight } from './button-effects';
import { PendingConnections, type ConnectionOutcome, type PendingConnection } from './PendingConnections';
import { LiveIsland } from './LiveIsland';
import { connectionStage } from './connection-progress';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, FilePenLine, KeyRound, LayoutGrid, List,
  LoaderCircle, Network, Pin, Plus, RefreshCw, Search, Server, SquareTerminal, X, Zap } from 'lucide-react';
import type { SSHHost, HostReachability } from '../../shared/contracts';
import type { StudioPage } from './WorkspaceStudio';

interface Props {
  onGuide?: () => void;
  logs?: () => void;
  openStudio?: (page: StudioPage) => void;
  updateButton?: ReactNode;
  firstHostForm?: ReactNode;
  connectedAliases?: Set<string>;
  pending?: PendingConnection[];
  outcome?: ConnectionOutcome;
  version?: string;
  hosts: SSHHost[];
  reachability?: ReadonlyMap<string, HostReachability>;
  checking?: boolean;
  busy: boolean;
  loading?: boolean;
  configError?: string;
  onReload?: () => void;
  message: string;
  onBack?: () => void;
  onLocal: () => void;
  onManual: () => void;
  onHost: (alias: string) => void;
  onAdd: () => void;
  onEdit: () => void;
  onKeys?: () => void;
}

const viewKey = 'nohop.hostView';
const pinnedKey = 'nohop.pinnedHosts';
const hostKey = (host: SSHHost) => 'ssh:' + host.alias.toLowerCase();

function readPins(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(pinnedKey) || '[]');
    return Array.isArray(stored) ? stored.filter(alias => typeof alias === 'string') : [];
  } catch { return []; }
}

function jumpPath(host: SSHHost) {
  return host.proxyJump?.toLowerCase() !== 'none' ? host.proxyJump : undefined;
}

function address({ user, host, port }: SSHHost) {
  const name = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host;
  return (user ? user + '@' : '') + name + ':' + port;
}

export function visibleHosts(hosts: SSHHost[], query: string, pinned: Set<string>, onlyPins = false) {
  const term = query.trim().toLowerCase();
  const matches = hosts.filter(host => (!onlyPins || pinned.has(host.alias)) && [host.alias, address(host), jumpPath(host)]
    .some(value => value?.toLowerCase().includes(term)));
  if (!pinned.size || onlyPins) return matches;
  return matches.sort((a, b) => Number(pinned.has(b.alias)) - Number(pinned.has(a.alias)));
}

function HostEntry({ host, pinned, toggle, busy, pending, connected, connect, status, checking }: {
  status?: HostReachability; checking?: boolean;
  host: SSHHost; pinned: boolean; toggle: () => void; busy: boolean; pending?: PendingConnection; connected: boolean; connect: () => void;
}) {
  const route = jumpPath(host);
  const pinLabel = (pinned ? '取消置顶 ' : '置顶 ') + host.alias;
  const endpoint = address(host);
  const offline = !!status?.issue;
  const probe = route ? '首跳' : 'SSH 端口';
  const detail = status ? probe + (offline ? ' · ' + status.issue + '，可刷新 SSH 主机重新检测' : '可达 · ' + status.latencyMs + ' ms') : '';
  const routeLabel = route ? '经 ' + route.split(',').join(' → ') : '直连';
  return <li className={`host-item${route ? ' routed' : ''}${offline ? ' offline' : ''}${pending ? ' connecting' : connected ? ' connected' : ''}`}
    onPointerMove={offline ? undefined : trackLight}>
    {pending && <i className="loading-edge" aria-hidden="true"/>}
    <button data-guide="host" className="host-card" disabled={busy || !!pending || offline} aria-busy={!!pending} onClick={connect} title={[host.alias, endpoint, detail].filter(Boolean).join(' · ')}>
      <span className="host-icon">{route ? <Network size={19}/> : <Server size={18}/>}</span>
      <strong>{host.alias}</strong>
      <code>{endpoint}</code>
      {pending && <span className="list-stage">{connectionStage(pending.progress)}</span>}
      <span className="host-route" title={route ? 'ProxyJump ' + route : '直接连接'}>
        <span>{routeLabel}</span>
        {status && !offline && <small className="host-latency" title={detail}>{route && '首跳 '}{status.latencyMs} ms</small>}
        {offline && <small className="host-reason">{status.issue}</small>}
      </span>
      <span className="host-action">{pending
        ? <><LoaderCircle className="spin" size={14}/><span>{connectionStage(pending.progress)}</span></>
        : offline ? <>{route ? '首跳不可达' : '不可达'}</>
        : checking && !status && !connected ? <>检测中</>
        : <>{connected ? '已连接' : '连接'}<ArrowRight size={14}/></>}</span>
    </button>
    {pending && <button className="cancel-host" aria-label={'取消连接 ' + host.alias} onClick={pending.cancel}>取消</button>}
    <button className="pin-host" aria-label={pinLabel} aria-pressed={pinned} title={pinLabel} onClick={toggle}>
      <Pin size={15} fill={pinned ? 'currentColor' : 'none'}/>
    </button>
  </li>;
}

function ConnectionHeader({ onBack, busy, pending, updateButton, version, onManual, onLocal, onKeys, onGuide }: Props) {
  return <header className="connection-hero">
    <div className="hero-sky" aria-hidden="true"><i/><i/><i/></div>
    <div className="hero-actions">
      {onBack && <button className="back" onClick={onBack} title="返回工作区 (Esc)"><ArrowLeft size={15}/>返回工作区</button>}
      <ThemePicker compact/>
      {updateButton}
    </div>
    <h1>Nohop Codex<span aria-hidden="true"/>{version && <small>v{version.replace(/^v/, '')}</small>}</h1>
    <p>连接{!onKeys && '本机或'}远程主机，继续上次的会话。</p>
    <div className="entry-points">
      <button className="primary" disabled={busy} onPointerMove={trackLight} onClick={onManual}><Zap size={17}/>临时链接</button>
      {onKeys ? <button disabled={busy} onPointerMove={trackLight} onClick={onKeys}><KeyRound size={17}/>密钥管理</button>
        : <button disabled={busy || pending?.some(item => item.key === 'local')} onPointerMove={trackLight} onClick={onLocal}><SquareTerminal size={17}/>本机终端</button>}
      {onGuide && <button className="guide-entry" onClick={onGuide}><BookOpen size={17}/>使用引导</button>}
    </div>
  </header>;
}

function HostPlaceholder({ loading, configError, busy, onReload, hosts, firstHostForm, noPins, reset }: Props & {
  noPins: boolean; reset: () => void;
}) {
  if (loading) return <div className="hosts-empty"><LoaderCircle className="spin" aria-label="正在读取 SSH 配置"/></div>;
  if (configError) return <div className="hosts-empty">
    <FilePenLine size={25}/><strong>无法读取 SSH 配置</strong>
    <span role="alert">{configError}</span>
    {onReload && <button className="secondary" disabled={busy} onClick={onReload}>重新读取</button>}
  </div>;
  if (hosts.length) return <div className="hosts-empty">
    <Search size={24}/><strong>{noPins ? '还没有置顶主机' : '没有匹配的主机'}</strong>
    <button className="secondary" onClick={reset}>显示全部主机</button>
  </div>;
  return <section className="first-host" aria-label="还没有 SSH 主机">
    <div className="server-art" aria-hidden="true"/>
    <div className="first-host-content">
      <h3>添加第一台主机</h3>
      {firstHostForm}
    </div>
  </section>;
}

export function ConnectionCenter(props: Props) {
  const [appearance, showAppearance] = useState(false);
  const { hosts, busy, loading, onReload, message, onBack, onHost, onAdd, onEdit, connectedAliases, pending = [] } = props;
  const example = usePracticeFields();
  const [typed, setQuery] = useState<string>();
  const query = typed ?? (example.hostSearch && hosts.some(h => h.alias === example.alias) ? example.hostSearch : '');
  const [grid, setGrid] = useState(() => {
    try { return localStorage.getItem(viewKey) !== 'list'; } catch { return true; }
  });
  const [pinned, setPinned] = useState(() => new Set(readPins()));
  const [onlyPins, setOnlyPins] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const matches = visibleHosts(hosts, query, pinned, onlyPins);
  const byKey = new Map(pending.map(item => [item.key, item]));
  // Hidden hosts and quick connections still need an accessible cancel action.
  const visibleKeys = pending.length && new Set(matches.map(hostKey));
  const outsideList = visibleKeys ? pending.filter(item => !visibleKeys.has(item.key)) : [];
  const statusOf = (host: SSHHost) => connectedAliases?.has(host.alias.toLowerCase()) || byKey.has(hostKey(host))
    ? undefined : props.reachability?.get(host.alias);
  const single = matches.length === 1 && !byKey.has(hostKey(matches[0])) && !statusOf(matches[0])?.issue ? matches[0] : undefined;

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey
        || document.querySelector('dialog[open], .modal-backdrop')) return;
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]')) return;
      if (event.key === '/' && search.current) {
        event.preventDefault();
        search.current.focus();
        search.current.select();
      }
      if (event.key === 'Escape') onBack?.();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onBack]);

  function togglePin(alias: string) {
    const next = new Set(pinned);
    if (next.has(alias)) next.delete(alias);
    else next.add(alias);
    setPinned(next);
    try { localStorage.setItem(pinnedKey, JSON.stringify([...next])); } catch { /* Private browsing. */ }
  }

  function setView(value: boolean) {
    setGrid(value);
    try { localStorage.setItem(viewKey, value ? 'grid' : 'list'); } catch { /* Session only. */ }
  }

  function navigate(event: React.KeyboardEvent<HTMLUListElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
    if (!event.key.startsWith('Arrow') && event.key !== 'Escape') return;
    const cards = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.host-card:not([aria-busy=true]), .cancel-host'));
    const index = cards.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    // Use the rendered row length so the keys follow responsive column changes.
    const nextRow = cards.findIndex(card => card.parentElement!.offsetTop !== cards[0].parentElement!.offsetTop);
    const columns = nextRow < 0 ? cards.length : nextRow;
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    if (event.key === 'Escape' || (event.key === 'ArrowUp' && index < columns)) {
      event.preventDefault();
      search.current?.focus();
    } else if (offsets[event.key]) {
      event.preventDefault();
      const step = offsets[event.key];
      let next = index + step;
      while (cards[next]?.disabled) next += step;
      cards[next]?.focus();
    }
  }

  const populated = hosts.length > 0;
  const filtered = onlyPins || !!query.trim();
  return <section className="connect-card">
    <LiveIsland pending={pending} outcome={props.outcome} autoExpand
      summary={{ icon: SquareTerminal, title: '连接中心', detail: loading ? '读取中' : hosts.length + ' 台主机', tone: 'idle' }}>
      {close => <><div className="island-actions">
        {populated && <button onClick={() => { close(); search.current?.focus(); search.current?.select(); }}><Search size={15}/>搜索主机</button>}
        <button disabled={busy} onClick={() => { close(); props.onManual(); }}><Zap size={15}/>临时链接</button>
        {onBack ? <button onClick={() => { close(); onBack(); }}><ArrowLeft size={15}/>工作区</button>
          : <button disabled={busy} onClick={() => { close(); onEdit(); }}><FilePenLine size={15}/>编辑配置</button>}
      </div>
      {props.openStudio && <div className="island-actions">
        <button onClick={() => { close(); props.openStudio?.('map'); }}><Network size={15}/>服务器星图</button>
        <button onClick={() => { close(); props.openStudio?.('layouts'); }}><LayoutGrid size={15}/>工作区快照</button>
      </div>}
      <div className="island-actions">
        <button onClick={() => { close(); showAppearance(true); }}>主题与性能</button>
        {props.logs && <button onClick={() => { close(); props.logs?.(); }}>连接记录</button>}
      </div></>}
    </LiveIsland>
    {appearance && <Dialog title="主题与性能" close={() => showAppearance(false)} focusInput={false}>
      <div className="settings"><ThemePicker/><AppearanceSettings/></div>
    </Dialog>}
    <ConnectionHeader {...props}/>
    <section className="host-library" aria-label="SSH 主机">
      <div className="connect-title">
        <h2>SSH 主机 <span className="count" aria-live="polite">{filtered && populated && matches.length + ' / '}{hosts.length}</span></h2>
        {onReload && populated && <button className="icon reload-hosts" disabled={busy || loading} onClick={onReload}
          title="刷新 SSH 主机并重新检测端口" aria-label="刷新 SSH 主机"><RefreshCw className={loading || props.checking ? 'spin' : ''} size={16}/></button>}
        <button className="secondary" disabled={busy} onClick={onEdit} title="编辑 ~/.ssh/config"><FilePenLine size={15}/>编辑配置</button>
        {populated && <button data-guide="add" className="primary" disabled={busy} onClick={onAdd}><Plus size={17}/>添加主机</button>}
      </div>
      {populated && <div className="host-tools">
        <div className="search-field">
          <Search size={17}/><input ref={search} value={query} placeholder="搜索主机或地址" aria-label="搜索 SSH 主机"
            autoCapitalize="none" spellCheck={false} aria-keyshortcuts="/" title="支持别名、地址、端口、用户名和跳板机" onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Enter' && single && !busy && !loading) onHost(single.alias);
              if (event.key === 'ArrowDown' && matches.length && !busy) {
                event.preventDefault();
                list.current?.querySelector<HTMLButtonElement>('.host-card:enabled, .cancel-host')?.focus();
              }
              if (event.key === 'Escape') {
                event.stopPropagation();
                if (query) setQuery(''); else event.currentTarget.blur();
              }
            }}/>
          {matches.length > 0 && <span className="host-guide" aria-hidden="true">
            {single ? <><kbd>Enter</kbd>连接</> : <><kbd>↓</kbd>选择主机</>}
          </span>}
          {query ? <button className="icon" aria-label="清除搜索" onClick={() => { setQuery(''); search.current?.focus(); }}><X size={15}/></button>
            : <kbd>/</kbd>}
        </div>
        <button className="filter-pins" aria-pressed={onlyPins} aria-label="仅看置顶" title="仅看置顶"
          onClick={() => setOnlyPins(!onlyPins)}><Pin size={15}/><span>仅看置顶</span></button>
        <div className="host-view" role="group" aria-label="主机视图">
          <button aria-pressed={grid} aria-label="网格视图" title="网格视图" onClick={() => setView(true)}><LayoutGrid size={16}/></button>
          <button aria-pressed={!grid} aria-label="列表视图" title="列表视图" onClick={() => setView(false)}><List size={18}/></button>
        </div>
      </div>}
      <PendingConnections items={outsideList}/>
      {message && <div className="message" role="status">
        {busy && <LoaderCircle className="spin" size={16}/>}{message}
      </div>}
      {matches.length > 0 ? <ul ref={list} className={grid ? 'host-grid' : 'host-list'} onKeyDown={navigate}>
        {matches.map(host => <HostEntry key={host.alias} host={host} busy={busy || !!loading} pinned={pinned.has(host.alias)}
          status={statusOf(host)} checking={props.checking} pending={byKey.get(hostKey(host))}
          connected={!!connectedAliases?.has(host.alias.toLowerCase())} toggle={() => togglePin(host.alias)} connect={() => onHost(host.alias)}/>)}
      </ul> : <HostPlaceholder {...props} noPins={onlyPins && !query.trim()}
        reset={() => { setQuery(''); setOnlyPins(false); search.current?.focus(); }}/>}
    </section>
  </section>;
}
