import { useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronRight, FilePenLine, KeyRound, LoaderCircle, Plus, Search, Server, SquareTerminal, Unplug, X } from 'lucide-react';
import type { SSHHost } from '../../shared/contracts';

interface Props {
  updateButton?: ReactNode;
  hosts: SSHHost[];
  busy: boolean;
  message: string;
  onBack?: () => void;
  onLocal: () => void;
  onManual: () => void;
  onHost: (alias: string) => void;
  onAdd: () => void;
  onEdit: () => void;
  onKeys?: () => void;
}

export function ConnectionCenter({ hosts, busy, message, onBack, onLocal, onManual, onHost, onAdd, onEdit, onKeys, updateButton }: Props) {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = hosts.filter(({ alias, user, host, port }) =>
    [alias, `${user ?? ''}@${host}:${port}`].some(value => value.toLowerCase().includes(term)));
  return <section className="connect-card">
    <header className="scenery">
      {updateButton}
      {onBack && <button className="back" onClick={onBack}><ArrowLeft size={15}/>返回工作区</button>}
      <h1><img src="./appicon.png" alt="" />Nohop Codex</h1>
      <p>连接{!onKeys && '本机或'}远程服务器，继续上次的会话。</p>
    </header>
    <div className="connections">
      <div className="entry-points">
        {!onKeys && <button disabled={busy} onClick={onLocal}>
          <span className="entry-icon"><SquareTerminal /></span>
          <span><strong>本机终端</strong><small>直接打开本机 Shell</small></span><ArrowUpRight size={17} />
        </button>}
        <button disabled={busy} onClick={onManual}>
          <span className="entry-icon blue"><Unplug /></span>
          <span><strong>快速连接</strong><small>手动输入 SSH 连接信息</small></span><ArrowUpRight size={17}/>
        </button>
        {onKeys && <button disabled={busy} onClick={onKeys}>
          <span className="entry-icon"><KeyRound /></span>
          <span><strong>密钥管理</strong><small>生成或导入密钥</small></span><ArrowUpRight size={17}/>
        </button>}
      </div>
      <div className="connect-title">
        <h2>SSH 主机 <span className="count">{hosts.length}</span></h2>
        {hosts.length > 0 && <div className="search-field">
          <Search size={16}/><input value={query} placeholder="搜索主机、地址或用户" aria-label="搜索 SSH 主机" onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Enter' && matches.length === 1 && !busy) onHost(matches[0].alias);
              if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery(''); }
            }}/>
          {query && <button className="icon" aria-label="清除搜索" onClick={() => setQuery('')}><X size={15}/></button>}
        </div>}
        <button className="secondary" disabled={busy} onClick={onEdit} title="编辑 ~/.ssh/config"><FilePenLine size={16}/>编辑配置</button>
        <button className="primary" disabled={busy} onClick={onAdd}><Plus size={17}/>添加主机</button>
      </div>
      {message && <div className="message" role="status">{busy && <LoaderCircle className="spin" size={16}/>}{message}</div>}
      <div className="host-list">
        {matches.map(item => <button className="host-card" key={item.alias} disabled={busy} onClick={() => onHost(item.alias)}>
          <Server size={18}/><strong>{item.alias}</strong><small>{item.user && `${item.user}@`}{item.host}:{item.port}</small><ChevronRight size={17}/>
        </button>)}
        {!matches.length && <div className="hosts-empty">
          {hosts.length ? <><Search/><strong>没有匹配的主机</strong><button onClick={() => setQuery('')}>清除搜索</button></>
            : <><Server/><strong>还没有 SSH 主机</strong><span>点击「添加主机」粘贴 SSH 命令，或直接编辑配置。</span></>}
        </div>}
      </div>
    </div>
  </section>;
}
