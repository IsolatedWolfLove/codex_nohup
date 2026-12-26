import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, CornerDownLeft, Plus, RefreshCw, Search, Server, SquareTerminal, X } from 'lucide-react';
import type { PersistentSession } from '../../shared/contracts';
import type { ServerConnection } from './use-workspace';
import { Dialog } from './TerminalTools';

interface Choice {
  server: string;
  name: string;
  opened: boolean;
  select: () => void;
  session?: PersistentSession;
}

export function SessionList({ choices, close, busy, pane }: { choices: Choice[]; close?: () => void; busy?: boolean; pane?: boolean }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!close && !pane && import.meta.env.MODE !== 'android' && window.matchMedia('(pointer: fine)').matches &&
        document.activeElement === document.body && !document.querySelector('dialog[open], .modal-backdrop, .connection-overlay')) {
      search.current?.focus({ preventScroll: true });
    }
  }, [close, pane]);
  const id = useId();
  const term = query.trim().toLowerCase();
  const includeServer = !!(close || pane);
  const matches = choices.filter(choice => (includeServer ? `${choice.server} ${choice.name}` : choice.name).toLowerCase().includes(term));
  const active = Math.min(index, matches.length - 1);
  useEffect(() => {
    if (search.current === document.activeElement) current.current?.scrollIntoView({ block: 'nearest' });
  }, [active, query]);
  const choose = (item: Choice) => {
    if (busy) return;
    close?.();
    item.select();
  };
  function filter(value: string) {
    setQuery(value);
    setIndex(0);
  }

  return <>
    <div className="search-field">
      <Search size={16}/>
      <input ref={search} placeholder={pane ? '搜索会话' : close ? '搜索服务器、分组或会话' : '搜索当前主机的会话'} aria-label="搜索会话"
        role="combobox" aria-expanded="true" aria-controls={id} aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
        autoCapitalize="none" spellCheck={false} value={query} onChange={event => filter(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape' && !close) {
            if (query) filter(''); else event.currentTarget.blur();
          }
          if (!matches.length) return;
          if (event.key === 'Enter') { event.preventDefault(); choose(matches[active]); }
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            setIndex((active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
          }
        }}/>
      {query && <button className="icon" aria-label="清除搜索" onClick={() => { filter(''); search.current?.focus(); }}><X size={15}/></button>}
    </div>
    <div className="switch-results" id={id} role="listbox" aria-label="会话" aria-busy={busy}>
      {matches.map((item, i) => <button role="option" id={`${id}-${i}`} aria-selected={active === i} ref={active === i ? current : undefined}
        key={i} onClick={() => choose(item)} disabled={busy} title={item.server + ' · ' + item.name}>
        <SquareTerminal size={17}/>
        <span>{includeServer && <small>{item.server}{!pane && ' · '}</small>}<span>{item.name}</span></span>
        {item.session && <small className="session-meta">
          {item.session.windows ? `${item.session.windows} 窗口 · ` : ''}{item.session.attached ? '已连接' : '可恢复'}
        </small>}
        <span className="switch-action">{item.opened ? '切换' : '进入'}<ArrowRight size={14}/></span>
      </button>)}
    </div>
    {!matches.length && <p className="empty">{choices.length ? '没有匹配的会话' : pane ? '暂无其他会话，可点上方 ＋ 新建' : '还没有可切换的会话'}</p>}
    {!pane && matches.length > 0 && <div className="switch-hints" aria-hidden="true">
      <kbd>↑</kbd><kbd>↓</kbd>选择<kbd><CornerDownLeft size={12}/></kbd>进入{close && <><kbd>Esc</kbd>关闭</>}
    </div>}
  </>;
}

export function SessionSwitcher({ choices, close, pane }: { choices: Choice[]; close: () => void; pane?: boolean }) {
  return <Dialog title={pane ? '选择分屏会话' : '切换会话'} className="session-switcher" close={close}>
    <SessionList choices={choices} close={close}/>
  </Dialog>;
}

export function WorkspaceStart({ server, sessions, refreshing, busy, create, open, retry }: {
  server: ServerConnection; sessions: PersistentSession[]; refreshing: boolean; busy: boolean;
  create: () => void; open: (name: string) => void; retry: () => void;
}) {
  const { info, input } = server;
  const name = input.alias || input.host;
  const available = info && info.backend !== 'none';
  return <section className="workspace-start" aria-label="会话列表">
    <div className="session-launcher" style={{ '--session-count': sessions.length } as React.CSSProperties}>
      <header>
        <span className="server-icon">{input.local ? <SquareTerminal/> : <Server/>}</span>
        <div>
          <h2 title={name}>{name}</h2>
          <small>{info ? `${info.platform === 'linux' ? 'Linux' : 'Windows'} · ${info.backend === 'none' ? '未安装会话管理器' : info.backend}` : server.status}</small>
        </div>
        {available ? <button className="primary" disabled={busy} onClick={create}><Plus size={16}/>新建会话</button>
          : !info && <button className="secondary" onClick={retry}><RefreshCw size={15}/>重试连接</button>}
      </header>
      {available && sessions.length > 0 ? <SessionList busy={busy}
        choices={sessions.map(session => ({ session, server: name, name: session.name, opened: false, select: () => open(session.name) }))}/>
        : <p className="empty">{!info ? '等待服务器连接后即可进入会话。' : !available ? '请安装 tmux 或 screen 后重新连接。'
          : refreshing ? '正在读取会话…' : '暂无持久会话，点击「新建会话」打开终端。'}</p>}
    </div>
  </section>;
}
