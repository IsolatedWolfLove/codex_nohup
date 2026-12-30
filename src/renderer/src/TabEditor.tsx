import { useState } from 'react';
import { ChevronDown, ChevronRight, Folder, X } from 'lucide-react';
import { Dialog } from './TerminalTools';
import { usePracticeFields } from './guide/fields';
import { StaleBadge, WorkingBadge } from './ActivityPanel';
import { groupNames, type SavedTab } from './workspace';

const colors = ['#76d9c8', '#c8acff', '#8fc4ff', '#f6bb7b', '#f49fae', '#b3db83'];
export function groupColor(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (31 * hash + name.charCodeAt(i)) >>> 0;
  const index = hash % colors.length;
  return `var(--group-${index}, ${colors[index]})`;
}

export function GroupButton({ name, count, collapsed, toggle, current, waiting, working = 0, stale = 0 }: {
  name: string; count: number; collapsed: boolean; toggle: () => void; current?: string; waiting?: boolean; working?: number; stale?: number;
}) {
  const staleLabel = stale ? stale + ' 个会话的 AI 状态待校准' : '';
  const workingLabel = working ? `${working} 个会话的 AI 正在工作` : '';
  return <button className="group-toggle" aria-current={current ? true : undefined} style={{ color: groupColor(name) }} aria-expanded={!collapsed} onClick={toggle}
    title={(collapsed ? '展开' : '收起') + '分组 · ' + name + (current ? ' · 当前会话 ' + current : '')}
    aria-label={['分组 ' + name, waiting && '等待输入', workingLabel, staleLabel].filter(Boolean).join(' · ')}>
    {collapsed ? <ChevronRight size={14}/> : <ChevronDown size={14}/>}<span className="group-name">{name}</span>
    {workingLabel && <WorkingBadge label={workingLabel}/>}{staleLabel && <StaleBadge label={staleLabel}/>}
    {waiting && <i title="等待输入"/>}<b>{count}</b>
  </button>;
}

export function TabEditor({ tab, tabs, server, save, close }: {
  tab: SavedTab; tabs: { group?: string }[]; server: string;
  save: (label: string, group: string, whole: boolean) => void; close: () => void;
}) {
  const example = usePracticeFields();
  const [label, setLabel] = useState(tab.label || example.label || '');
  const [group, setGroup] = useState(tab.group || '');
  const [whole, setWhole] = useState(false);
  const groups = groupNames(tabs);
  const count = tabs.filter(t => t.group === tab.group).length;
  const editGroup = !!tab.group && count > 1 && tab.group !== group.trim();
  return <Dialog title="标签命名与分组" close={close}>
    <form className="tab-editor" onSubmit={e => { e.preventDefault(); save(label, group, whole && editGroup); }}>
      <p>{server} · {tab.name}　备注保存在本机，关闭标签后仍保留。</p>
      <label>标签名<input maxLength={48} placeholder={tab.name} value={label} onChange={e => setLabel(e.target.value)}/></label>
      <GroupPicker groups={groups} group={group} setGroup={setGroup}/>
      {editGroup && <label className="edit-whole"><input type="checkbox" checked={whole} onChange={e => setWhole(e.target.checked)}/>
        {group.trim() ? `将「${tab.group}」的 ${count} 个会话一起移到「${group.trim()}」` : `解散「${tab.group}」分组，保留全部 ${count} 个会话`}</label>}
      <footer><button type="button" className="reset-label" onClick={() => setLabel('')} disabled={!label}><X size={14}/>恢复原名</button>
        <button className="secondary" type="button" onClick={close}>取消</button><button className="primary">保存</button></footer>
    </form>
  </Dialog>;
}

export function GroupPicker({ groups, group, setGroup }: {
  groups: string[]; group: string; setGroup: (name: string) => void;
}) {
  return <div className="group-picker">
      <label>分组名<input maxLength={24} value={group} placeholder="输入新分组名，留空则不分组" onChange={e => setGroup(e.target.value)}/></label>
      {groups.length > 0 && <div className="group-choices">
        <button type="button" onClick={() => setGroup('')} aria-pressed={!group.trim()}>不分组</button>
        {groups.map(name => <button type="button" key={name} aria-pressed={group.trim() === name} style={{ color: groupColor(name) }} onClick={() => setGroup(name)}>{name}</button>)}
      </div>}
  </div>;
}

export interface Conversation {
  name: string;
  waiting?: boolean;
  label?: string;
  group?: string;
}

export function ConversationGroups({ server, conversations, groups, save, close }: {
  server: string; conversations: Conversation[]; groups: string[];
  save: (names: string[], group: string) => void; close: () => void;
}) {
  const [checked, setChecked] = useState(new Set<string>());
  const example = usePracticeFields();
  const [group, setGroup] = useState(example.group || '');
  const selected = conversations.filter(item => checked.has(item.name));
  const all = selected.length === conversations.length;
  const changed = (!example.group || selected.length >= 2) && selected.some(item => (item.group || '') !== group.trim());
  return <Dialog className="conversation-groups" title="对话分组" close={close} focusInput={false}>
    <form onSubmit={event => {
      event.preventDefault();
      if (changed) save(selected.map(item => item.name), group);
    }}>
      <div className="conversation-summary">
        <span title={server}>{server} · 已选 {selected.length} / {conversations.length}</span>
        <button type="button" onClick={() => setChecked(new Set(all ? [] : conversations.map(item => item.name)))}>
          {all ? '取消全选' : '全选'}
        </button>
      </div>
      <div className="conversation-list" role="group" aria-label="选择要分组的对话">
        {conversations.map(item => <label key={item.name}>
          <input type="checkbox" checked={checked.has(item.name)} onChange={() => setChecked(old => {
            const next = new Set(old);
            if (next.has(item.name)) next.delete(item.name); else next.add(item.name);
            return next;
          })}/>
          <span title={item.name}>{item.label || item.name}{item.label && <small>{item.name}</small>}</span>
          {item.group && <small title={item.group} style={{ color: groupColor(item.group) }}><Folder size={13}/>{item.group}</small>}
        </label>)}
      </div>
      <GroupPicker groups={groups} group={group} setGroup={setGroup}/>
      <p>新分组默认折叠。分组只保存在本机，不会打断会话。</p>
      <footer><button type="button" className="secondary" onClick={close}>取消</button>
        <button className="primary" disabled={!changed}>{group.trim() ? groups.includes(group.trim()) ? '移入分组' : '创建分组' : '移出分组'}</button>
      </footer>
    </form>
  </Dialog>;
}
