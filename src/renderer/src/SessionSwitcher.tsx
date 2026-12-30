import { fuzzyMatch, savedCommands, saveCommands, type Command } from './palette';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, CornerDownLeft, Plus, RefreshCw, Search, Server, SquareTerminal, X } from 'lucide-react';
import type { PersistentSession } from '../../shared/contracts';
import type { ServerConnection } from './use-workspace';
import { groupTabs } from './workspace';
import type { Conversation } from './TabEditor';
import { Dialog } from './TerminalTools';
import { usePracticeFields } from './guide/fields';

interface Grouping { collapsed: string[]; toggle: (name: string) => void }
interface Choice {
  group?: string;
  header?: { count: number; expanded: boolean };
  server: string;
  name: string;
  opened: boolean;
  select: () => void;
  session?: PersistentSession;
  command?: boolean;
}

export function SessionList({ choices, close, busy, pane, commands, grouping }: { grouping?: Grouping; commands?: Command[]; choices: Choice[]; close?: () => void; busy?: boolean; pane?: boolean }) {
  const { sessionSearch } = usePracticeFields();
  const [query, setQuery] = useState(close ? sessionSearch ?? '' : '');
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
  const [stars, setStars] = useState(() => commands ? savedCommands('stars') : []);
  const [recent] = useState(() => commands ? savedCommands('recent') : []);
  const actions = commands && term.startsWith('>');
  const order = [...stars, ...recent];
  const rank = (name: string) => order.includes(name) ? order.indexOf(name) : order.length;
  const results: Choice[] = actions ? commands.filter(c => fuzzyMatch(c.name, term.slice(1)))
    .sort((a,b) => rank(a.name) - rank(b.name)).map(({ name, run }) => ({
      name, opened: false, command: true, server: stars.includes(name) ? '★ 收藏' : recent.includes(name) ? '最近' : '操作',
      select: () => { saveCommands('recent', [name, ...recent.filter(v => v !== name)].slice(0, 6)); run(); },
    })) : choices.filter(choice => choice.group?.toLowerCase().includes(term) || (includeServer ? `${choice.server} ${choice.name}` : choice.name).toLowerCase().includes(term));
  // Searching always reaches folded conversations without changing the tree.
  const tree = !term && grouping && choices.some(c => c.group);
  const matches = tree ? groupTabs(results).flatMap<Choice>(({ name, items }) => {
    if (!name) return items;
    const expanded = !grouping.collapsed.includes(name);
    const header = { name, server: '', opened: false, header: { count: items.length, expanded }, select: () => grouping.toggle(name) };
    return expanded ? [header, ...items] : [header];
  }) : results;
  const active = Math.min(index, matches.length - 1);
  useEffect(() => {
    if (search.current === document.activeElement) current.current?.scrollIntoView({ block: 'nearest' });
  }, [active, query]);
  const choose = (item: Choice) => {
    if (busy) return;
    if (!item.header) close?.();
    item.select();
  };
  function filter(value: string) {
    setQuery(value);
    setIndex(0);
  }

  const actionName = actions && matches[active]?.name;
  return <>
    {commands && <div className="palette-tabs">
      <button aria-pressed={!actions} onClick={() => { filter(''); search.current?.focus(); }}>会话</button>
      <button aria-pressed={actions} onClick={() => { filter('> '); search.current?.focus(); }}>&gt; 操作</button>
      {actionName && <button onClick={() => {
        const next = stars.includes(actionName) ? stars.filter(n => n !== actionName) : [actionName, ...stars];
        saveCommands('stars', next); setStars(next); setIndex(0); search.current?.focus();
      }}>{stars.includes(actionName) ? '取消收藏' : '☆ 收藏当前操作'}</button>}
    </div>}
    <div className="search-field">
      <Search size={16}/>
      <input ref={search} placeholder={pane ? '搜索会话' : close ? '搜索会话，输入 > 查找操作' : '搜索当前主机的会话'} aria-label="搜索会话"
        role="combobox" aria-haspopup={tree ? 'tree' : 'listbox'} aria-expanded="true" aria-controls={id} aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
        autoCapitalize="none" spellCheck={false} value={query} onChange={event => filter(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape' && !close) {
            if (query) filter(''); else event.currentTarget.blur();
          }
          if (!matches.length) return;
          if (tree && matches[active].header && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
            event.preventDefault();
            if (matches[active].header!.expanded !== (event.key === 'ArrowRight')) choose(matches[active]);
          }
          if (event.key === 'Enter') { event.preventDefault(); choose(matches[active]); }
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            setIndex((active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
          }
        }}/>
      {query && <button className="icon" aria-label="清除搜索" onClick={() => { filter(''); search.current?.focus(); }}><X size={15}/></button>}
    </div>
    <div className="switch-results" id={id} role={tree ? 'tree' : 'listbox'} aria-label="会话" aria-busy={busy}>
      {matches.map((item, i) => <button data-guide="session" role={tree ? 'treeitem' : 'option'} aria-expanded={item.header?.expanded}
        aria-level={tree ? item.group ? 2 : 1 : undefined} id={`${id}-${i}`} aria-selected={active === i} ref={active === i ? current : undefined}
        key={i} onPointerEnter={() => { if (actions) setIndex(i); }} onClick={() => choose(item)} disabled={busy} title={item.header ? item.name : item.server + ' · ' + item.name}>
        {item.header ? item.header.expanded ? <ChevronDown size={17}/> : <ChevronRight size={17}/> : <SquareTerminal size={17}/>}
        <span>{includeServer && !item.header && <small>{item.server}{!pane && ' · '}</small>}<span>{item.name}</span></span>
        {item.session && <small className="session-meta">
          {item.session.windows ? `${item.session.windows} 窗口 · ` : ''}{item.session.attached ? '已连接' : '可恢复'}
        </small>}
        {item.header ? <small>{item.header.count} 个会话</small> : <span className="switch-action">{item.command ? '执行' : item.opened ? '切换' : '进入'}<ArrowRight size={14}/></span>}
      </button>)}
    </div>
    {!matches.length && <p className="empty">{actions ? '没有匹配的操作' : choices.length ? '没有匹配的会话' : pane ? '暂无其他会话，可点上方 ＋ 新建' : '还没有可切换的会话'}</p>}
    {!pane && matches.length > 0 && <div className="switch-hints" aria-hidden="true">
      <kbd>↑</kbd><kbd>↓</kbd>选择<kbd><CornerDownLeft size={12}/></kbd>进入{close && <><kbd>Esc</kbd>关闭</>}
    </div>}
  </>;
}

export function SessionSwitcher({ choices, close, pane, commands, grouping }: { grouping?: Grouping; commands?: Command[]; choices: Choice[]; close: () => void; pane?: boolean }) {
  return <Dialog title={pane ? '选择分屏会话' : '切换会话'} className="session-switcher" close={close}>
    <SessionList choices={choices} grouping={grouping} close={close} commands={commands}/>
  </Dialog>;
}

export function WorkspaceStart({ server, sessions, refreshing, busy, create, open, retry, grouping }: {
  server: ServerConnection; sessions: (PersistentSession & Conversation)[]; grouping?: Grouping; refreshing: boolean; busy: boolean;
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
        {available ? <button data-guide="new" className="primary" disabled={busy} onClick={create}><Plus size={16}/>新建会话</button>
          : !info && <button className="secondary" onClick={retry}><RefreshCw size={15}/>重试连接</button>}
      </header>
      {available && sessions.length > 0 ? <SessionList busy={busy} grouping={grouping}
        choices={sessions.map(session => ({ session, server: name, group: session.group,
          name: session.label ? session.label + ' · ' + session.name : session.name, opened: false, select: () => open(session.name) }))}/>
        : <p className="empty">{!info ? '等待服务器连接后即可进入会话。' : !available ? '请安装 tmux 或 screen 后重新连接。'
          : refreshing ? '正在读取会话…' : '暂无持久会话，点击「新建会话」打开终端。'}</p>}
    </div>
  </section>;
}
