import { useState } from 'react';
import { ArrowDown, ArrowUp, Pencil, Trash2 } from 'lucide-react';
import { Dialog } from './TerminalTools';
import { guideAction } from './guide/events';
import { usePracticeFields } from './guide/fields';
import { defaultShortcuts, keyGroups, keyLabel, presets, shortcutData, shortcutLabel,
  shortcutStorageKey, type MobileShortcut } from './mobile-shortcuts';

const newShortcut = (): MobileShortcut => ({ id: crypto.randomUUID(), label: '', kind: 'key', key: 'Esc', text: '', ctrl: false, alt: false, shift: false, enter: false });
const groupFor = (key: string) => keyGroups.find(group => group.keys.includes(key.length === 1 ? key.toLowerCase() : key)) ?? keyGroups[0];

function KeyPicker({ item, update }: { item: MobileShortcut; update: (changes: Partial<MobileShortcut>) => void }) {
  const [group, setGroup] = useState(() => groupFor(item.key));
  const name = shortcutLabel(item);
  return <>
    <div className="key-preview">当前组合<kbd key={name}>{name}</kbd></div>
    <div className="key-presets" role="group" aria-label="常用组合">
      {presets.map(preset => {
        const label = shortcutLabel({ ...item, ...preset });
        return <button type="button" key={label} data-guide={label === 'Ctrl+U' ? 'ctrl-u' : undefined} aria-pressed={label === name}
          onClick={() => { update(preset); setGroup(groupFor(preset.key)); }}>{label}</button>;
      })}
    </div>
    <div className="key-modifiers" role="group" aria-label="组合键">
      {(['ctrl', 'alt', 'shift'] as const).map(mod => <button type="button" key={mod} aria-pressed={item[mod]}
        onClick={() => update({ [mod]: !item[mod] })}>{mod === 'ctrl' ? 'Ctrl' : mod === 'alt' ? 'Alt' : 'Shift'}</button>)}
    </div>
    <div className="key-categories" role="group" aria-label="按键分类">
      {keyGroups.map(entry => <button type="button" key={entry.label} aria-pressed={group === entry}
        onClick={() => setGroup(entry)}>{entry.label}</button>)}
    </div>
    <div className={'key-grid' + (group === keyGroups[0] ? ' special-keys' : '')} role="group" aria-label="选择按键">
      {group.keys.map(key => <button type="button" key={key} aria-pressed={keyLabel(key) === keyLabel(item.key)}
        onClick={() => update({ key })}>{keyLabel(key)}</button>)}
    </div>
  </>;
}

export function ShortcutDialog({ keys, close }: { keys: MobileShortcut[]; close: () => void }) {
  const [draft, setDraft] = useState(keys);
  const [manage, setManage] = useState(false);
  const { shortcut } = usePracticeFields();
  const [item, setItem] = useState(() => ({ ...newShortcut(), ...shortcut }));
  const [error, setError] = useState('');
  const editing = draft.some(key => key.id === item.id);
  const suggested = item.kind === 'key' ? shortcutLabel(item) : item.text.trim().slice(0, 16);
  function update(changes: Partial<MobileShortcut>) {
    setItem({ ...item, ...changes });
    setError('');
  }
  function move(index: number, delta: number) {
    const next = [...draft];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    setDraft(next);
  }
  function save() {
    let next = draft;
    if (!manage) {
      if (item.kind === 'text' && !item.text) { setError('请输入要发送的文本'); return; }
      if (!editing && draft.length >= 40) { setError('最多添加 40 个快捷键'); return; }
      const updated = { ...item, label: item.label.trim() || suggested || '文本' };
      try { shortcutData(updated); }
      catch (error) { setError(error instanceof Error ? error.message : String(error)); return; }
      next = editing ? draft.map(key => key.id === item.id ? updated : key) : [...draft, updated];
    }
    try {
      localStorage.setItem(shortcutStorageKey, JSON.stringify(next));
      window.dispatchEvent(new Event('nohop:shortcuts'));
      if (!manage && shortcutData(item) === '\x15') guideAction('added-ctrl');
      if (!manage && item.kind === 'text' && item.enter && item.text.trim() === 'ls reports') guideAction('added-reports');
      close();
    } catch { setError('无法保存快捷键，请检查本机存储空间'); }
  }
  return <Dialog className="shortcuts-modal" title={editing ? '编辑快捷键' : '手机快捷键'} focusInput={false} close={close}>
    <div className="shortcut-tabs">
      <button aria-pressed={!manage && item.kind === 'key'} onClick={() => { setManage(false); update({ kind: 'key' }); }}>组合按键</button>
      <button data-guide="text-key" aria-pressed={!manage && item.kind === 'text'} onClick={() => { setManage(false); update({ kind: 'text' }); }}>常用文本</button>
      <button aria-pressed={manage} onClick={() => { setManage(true); setItem(newShortcut()); setError(''); }}>管理 · {draft.length}</button>
    </div>
    <div className="shortcut-body" key={manage ? 'manage' : item.kind}>
      {manage ? <div className="shortcut-list">
        {draft.map((key, index) => <div key={key.id}>
          <span>{key.label}{key.label !== shortcutLabel(key) && <small>{key.kind === 'text' ? '文本' : shortcutLabel(key)}</small>}</span>
          <button aria-label={`上移 ${key.label}`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={16}/></button>
          <button aria-label={`下移 ${key.label}`} disabled={index === draft.length - 1} onClick={() => move(index, 1)}><ArrowDown size={16}/></button>
          <button aria-label={`编辑 ${key.label}`} onClick={() => {
            setManage(false);
            setItem({ ...key, label: key.kind === 'key' && key.label === shortcutLabel(key) ? '' : key.label });
          }}><Pencil size={16}/></button>
          <button aria-label={`移除 ${key.label}`} className="danger" onClick={() => setDraft(draft.filter(k => k.id !== key.id))}><Trash2 size={16}/></button>
        </div>)}
        <button className="secondary" onClick={() => setDraft(defaultShortcuts)}>恢复默认</button>
      </div> : <>
        {item.kind === 'key' ? <KeyPicker item={item} update={update}/> : <>
          <label>发送的文本<textarea maxLength={4096} rows={4} value={item.text} onChange={event => update({ text: event.target.value })}/></label>
          <label className="shortcut-enter"><input type="checkbox" checked={item.enter} onChange={event => update({ enter: event.target.checked })}/>发送后回车</label>
        </>}
        <label className="shortcut-name">按钮名称（可选）<input maxLength={32} value={item.label}
          onChange={event => update({ label: event.target.value })} placeholder={suggested || '自动命名'}/></label>
      </>}
    </div>
    {error && <p className="message" role="alert">{error}</p>}
    <footer><button className="secondary" onClick={close}>取消</button>
      <button className="primary" onClick={save}>{manage ? '保存' : editing ? '保存修改' : '添加到快捷栏'}</button></footer>
  </Dialog>;
}
