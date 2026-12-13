import { useEffect, useRef, useState } from 'react';
import { Search, SquareTerminal } from 'lucide-react';
import { Dialog } from './TerminalTools';

interface Choice {
  server: string;
  name: string;
  opened: boolean;
  select: () => void;
}

export function SessionSwitcher({ choices, close }: { choices: Choice[]; close: () => void }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const current = useRef<HTMLButtonElement>(null);
  const matches = choices.filter(choice => `${choice.server} ${choice.name}`.toLowerCase().includes(query.trim().toLowerCase()));
  const active = Math.min(index, matches.length - 1);
  useEffect(() => { current.current?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const choose = (item: Choice) => { close(); item.select(); };
  return <Dialog title="切换会话" close={close}>
    <div className="search-field"><Search size={17}/><input placeholder="搜索已打开的标签和当前服务器的会话" aria-label="搜索会话"
      role="combobox" aria-expanded="true" aria-controls="switch-results" aria-activedescendant={active >= 0 ? `choice-${active}` : undefined}
      value={query} onChange={event => { setQuery(event.target.value); setIndex(0); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || !matches.length) return;
        if (event.key === 'Enter') { event.preventDefault(); choose(matches[active]); }
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          setIndex((active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
        }
      }}/></div>
    <div className="switch-results" id="switch-results" role="listbox" aria-label="会话">
      {matches.map((item, i) => <button role="option" id={`choice-${i}`} aria-selected={active === i} ref={active === i ? current : undefined}
        key={i} onClick={() => choose(item)}><SquareTerminal size={16}/><span>{item.server} · {item.name}</span><small>{item.opened ? '切换' : '进入'}</small></button>)}
      {!matches.length && <p className="empty">没有匹配的会话</p>}
    </div>
  </Dialog>;
}
