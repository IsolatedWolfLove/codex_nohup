import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronRight, FilePenLine, KeyRound, LayoutGrid, List,
  LoaderCircle, Network, Pin, Plus, Search, Server, SquareTerminal, X, Zap } from 'lucide-react';
import type { SSHHost } from '../../shared/contracts';

interface Props {
  updateButton?: ReactNode;
  version?: string;
  hosts: SSHHost[];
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

export function visibleHosts(hosts: SSHHost[], query: string, pinned: Set<string>) {
  const term = query.trim().toLowerCase();
  const matches = hosts.filter(host => [host.alias, address(host), jumpPath(host)]
    .some(value => value?.toLowerCase().includes(term)));
  if (!pinned.size) return matches;
  return matches.sort((a, b) => Number(pinned.has(b.alias)) - Number(pinned.has(a.alias)));
}

function HostEntry({ host, pinned, toggle, busy, connect }: {
  host: SSHHost; pinned: boolean; toggle: () => void; busy: boolean; connect: () => void;
}) {
  const route = jumpPath(host);
  const pinLabel = (pinned ? '取消置顶 ' : '置顶 ') + host.alias;
  const endpoint = address(host);
  return <li className="host-item">
    <button className="host-card" disabled={busy} onClick={connect} title={endpoint}>
      <span className="host-icon">{route ? <Network size={20}/> : <Server size={19}/>}</span>
      <strong>{host.alias}</strong>
      <code>{endpoint}</code>
      <span className="host-route" title={route ? 'ProxyJump ' + route : '直接连接'}>
        <span>{route ? '经 ' + route.split(',').join(' → ') : '直连'}</span>
      </span>
      <ChevronRight className="host-arrow" size={16}/>
    </button>
    <button className="pin-host" aria-label={pinLabel} aria-pressed={pinned} title={pinLabel} onClick={toggle}>
      <Pin size={15} fill={pinned ? 'currentColor' : 'none'}/>
    </button>
  </li>;
}

export function ConnectionCenter({ hosts, busy, loading, configError, onReload, message, onBack, onLocal, onManual, onHost, onAdd,
  onEdit, onKeys, updateButton, version }: Props) {
  const [query, setQuery] = useState('');
  const [grid, setGrid] = useState(() => {
    try { return localStorage.getItem(viewKey) !== 'list'; } catch { return true; }
  });
  const [pinned, setPinned] = useState(() => new Set(readPins()));
  const search = useRef<HTMLInputElement>(null);
  const matches = visibleHosts(hosts, query, pinned);

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open], .modal-backdrop')) return;
      if (event.key === '/' && !event.altKey && !event.ctrlKey && !event.metaKey && search.current && event.target !== search.current) {
        event.preventDefault();
        search.current.focus();
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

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

  return <section className="connect-card">
    <header className="connection-hero">
      <div className="hero-actions">
        {onBack && <button className="back" onClick={onBack}><ArrowLeft size={15}/>返回工作区</button>}
        {updateButton}
      </div>
      <h1>Nohop Codex{version && <small>v{version.replace(/^v/, '')}</small>}</h1>
      <p>连接{!onKeys && '本机或'}远程主机，继续上次的会话。</p>
      <div className="entry-points">
        <button className="primary" disabled={busy} onClick={onManual}><Zap size={17}/>快速连接</button>
        {onKeys ? <button disabled={busy} onClick={onKeys}><KeyRound size={17}/>密钥管理</button>
          : <button disabled={busy} onClick={onLocal}><SquareTerminal size={17}/>本机终端</button>}
      </div>
    </header>
    <div className="connect-title">
      <h2>SSH 主机 <span className="count">{hosts.length}</span></h2>
      {!!hosts.length && <div className="search-field">
        <Search size={16}/><input ref={search} value={query} placeholder="搜索主机、地址或用户" aria-label="搜索 SSH 主机"
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter' && matches.length === 1 && !busy) onHost(matches[0].alias);
            if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery(''); }
          }}/>
        {query ? <button className="icon" aria-label="清除搜索" onClick={() => { setQuery(''); search.current?.focus(); }}><X size={15}/></button>
          : <kbd>/</kbd>}
      </div>}
      {!!hosts.length && <div className="host-view" role="group" aria-label="主机视图">
        <button aria-pressed={grid} aria-label="网格视图" title="网格视图" onClick={() => setView(true)}><LayoutGrid size={15}/></button>
        <button aria-pressed={!grid} aria-label="列表视图" title="列表视图" onClick={() => setView(false)}><List size={17}/></button>
      </div>}
      <button className="secondary" disabled={busy} onClick={onEdit} title="编辑 ~/.ssh/config"><FilePenLine size={15}/>编辑配置</button>
      <button className="primary" disabled={busy} onClick={onAdd}><Plus size={17}/>添加主机</button>
    </div>
    {message && <div className="message" role="status">{busy && <LoaderCircle className="spin" size={16}/>}{message}</div>}
    {matches.length > 0 ? <ul className={grid ? 'host-grid' : 'host-list'}>
      {matches.map(host => <HostEntry key={host.alias} host={host} busy={busy} pinned={pinned.has(host.alias)}
        toggle={() => togglePin(host.alias)} connect={() => onHost(host.alias)}/>)}
    </ul> : <div className="hosts-empty">
      {loading ? <LoaderCircle className="spin" aria-label="正在读取 SSH 配置"/> : configError ? <>
        <FilePenLine size={25}/><strong>无法读取 SSH 配置</strong>
        <span role="alert">{configError}</span>
        {onReload && <button disabled={busy} onClick={onReload}>重新读取</button>}
      </> : hosts.length
        ? <><Search size={24}/><strong>没有匹配的主机</strong><button onClick={() => setQuery('')}>清除搜索</button></>
        : <>
          <div className="empty-network" aria-hidden="true"><SquareTerminal/><i/><span><Server size={26}/></span><i/><Network/></div>
          <strong>还没有 SSH 主机</strong>
          <span>粘贴常用的 SSH 命令，把第一台服务器添加到这里。</span>
          <button disabled={busy} onClick={onAdd}>添加第一台主机 <ArrowUpRight size={15}/></button>
        </>}
    </div>}
  </section>;
}
