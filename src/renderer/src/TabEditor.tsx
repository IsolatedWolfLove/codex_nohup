import { useState } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { Dialog } from './TerminalTools';
import type { SavedTab } from './workspace';

const colors = ['#76d9c8', '#c8acff', '#8fc4ff', '#f6bb7b', '#f49fae', '#b3db83'];
export function groupColor(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (31 * hash + name.charCodeAt(i)) >>> 0;
  const index = hash % colors.length;
  return `var(--group-${index}, ${colors[index]})`;
}

export function GroupButton({ name, count, collapsed, toggle }: {
  name: string; count: number; collapsed: boolean; toggle: () => void;
}) {
  return <button className="group-toggle" style={{ color: groupColor(name) }} aria-expanded={!collapsed} onClick={toggle}
    title={(collapsed ? '展开' : '收起') + '分组 · ' + name} aria-label={'分组 ' + name}>
    {collapsed ? <ChevronRight size={14}/> : <ChevronDown size={14}/>}<span>{name}</span><b>{count}</b>
  </button>;
}

export function TabEditor({ tab, tabs, server, save, close }: {
  tab: SavedTab; tabs: SavedTab[]; server: string;
  save: (label: string, group: string, whole: boolean) => void; close: () => void;
}) {
  const [label, setLabel] = useState(tab.label || '');
  const [group, setGroup] = useState(tab.group || '');
  const [whole, setWhole] = useState(false);
  const groups = Array.from(new Set(tabs.flatMap(t => t.group ? [t.group] : [])));
  const count = tabs.filter(t => t.group === tab.group).length;
  const editGroup = !!tab.group && count > 1 && tab.group !== group.trim();
  return <Dialog title="标签命名与分组" close={close}>
    <form className="tab-editor" onSubmit={e => { e.preventDefault(); save(label, group, whole && editGroup); }}>
      <p>{server} · {tab.name}　仅修改本机的显示方式。</p>
      <label>标签名<input maxLength={48} placeholder={tab.name} value={label} onChange={e => setLabel(e.target.value)}/></label>
      <label>分组名<input maxLength={24} value={group} placeholder="输入新分组名，留空则不分组" onChange={e => setGroup(e.target.value)}/></label>
      {groups.length > 0 && <div className="group-choices">
        <button type="button" onClick={() => setGroup('')} aria-pressed={!group.trim()}>不分组</button>
        {groups.map(name => <button type="button" key={name} aria-pressed={group.trim() === name} style={{ color: groupColor(name) }} onClick={() => setGroup(name)}>{name}</button>)}
      </div>}
      {editGroup && <label className="edit-whole"><input type="checkbox" checked={whole} onChange={e => setWhole(e.target.checked)}/>
        {group.trim() ? `将「${tab.group}」的 ${count} 个标签一起移到「${group.trim()}」` : `解散「${tab.group}」分组，保留全部 ${count} 个标签`}</label>}
      <footer><button type="button" className="reset-label" onClick={() => setLabel('')} disabled={!label}><X size={14}/>恢复原名</button>
        <button className="secondary" type="button" onClick={close}>取消</button><button className="primary">保存</button></footer>
    </form>
  </Dialog>;
}
