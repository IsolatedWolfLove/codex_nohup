import { haptic } from './feedback';
import { guideAction } from './guide/events';
import { useEffect, useRef, useState } from 'react';
import { Hand, Settings2, X } from 'lucide-react';
import { defaultShortcuts, presets, shortcutData, shortcutLabel, type MobileShortcut } from './mobile-shortcuts';
import { Dialog } from './TerminalTools';
import './wheel.css';

const storage = 'nohop.thumb-wheel.v1';
const builtIn = [...defaultShortcuts, ...presets.map((preset, i) => {
  const key = { ...defaultShortcuts[0], ...preset, id: 'preset-' + i };
  return { ...key, label: shortcutLabel(key) };
})];
const defaults = ['↑', 'Tab', 'Ctrl+E', 'Esc', 'Ctrl+A', 'Ctrl+R'].map(label => builtIn.find(k => k.label === label)!);

export function ShortcutWheel({ keys, send, pointer, dismiss }: {
  keys: MobileShortcut[]; send: (data: string) => void; pointer: number; dismiss: () => void;
}) {
  const options = [...new Map([...builtIn, ...keys].map(k => [k.id, k])).values()];
  const [items, setItems] = useState(() => {
    try {
      const values = JSON.parse(localStorage.getItem(storage) || '[]');
      return defaults.map((fallback, i) => options.find(k => k.id === values[i]) ?? fallback);
    } catch { return defaults; }
  });
  const [editing, edit] = useState(false);
  const [error, report] = useState('');
  const [aim, highlight] = useState(-1);
  const hub = useRef<HTMLButtonElement>(null);
  const drag = useRef({ id: pointer, fromHub: false, moved: false });
  const fire = (i: number) => {
    haptic('select');
    dismiss(); send(shortcutData(items[i]));
    if (items[i].key === '↑') guideAction('wheel-key');
  };
  const current = useRef({ fire, dismiss });
  current.current = { fire, dismiss };
  useEffect(() => {
    if (editing) return;
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    const target = (e: PointerEvent) => {
      const box = hub.current!.getBoundingClientRect();
      const dx = e.clientX - box.left - box.width / 2, dy = e.clientY - box.top - box.height / 2;
      const distance = Math.hypot(dx, dy);
      const radius = hub.current!.parentElement!.offsetWidth / 2;
      if (distance < radius * .5 || distance > radius + (drag.current.fromHub ? 72 : 32)) return -1;
      return (Math.round(Math.atan2(dx, -dy) * 3 / Math.PI) + 6) % 6;
    };
    window.addEventListener('pointerdown', () => { drag.current.id = -1; }, options);
    window.addEventListener('pointermove', e => {
      if (e.pointerId === drag.current.id && e.buttons) {
        drag.current.moved = true;
        highlight(target(e));
      }
    }, options);
    window.addEventListener('pointerup', e => {
      if (e.pointerId !== drag.current.id) return;
      const i = drag.current.moved ? target(e) : -1;
      drag.current.id = -1;
      highlight(-1);
      if (i >= 0) current.current.fire(i);
    }, options);
    window.addEventListener('pointercancel', () => { drag.current.id = -1; highlight(-1); }, options);
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation(); current.current.dismiss();
      }
    }, options);
    return () => events.abort();
  }, [editing]);
  if (editing) return <Dialog title="自定义拇指轮盘" close={dismiss} focusInput={false}>
    <p>从顶部开始顺时针设置。可选用快捷栏里的自定义按键。</p>
    <div className="wheel-slots">{items.map((key, i) =>
      <label key={i}>{['顶部', '右上', '右下', '底部', '左下', '左上'][i]}
        <select value={key.id} onChange={e => setItems(items.map((k, j) => j === i ? options[e.target.selectedIndex] : k))}>
          {options.map(k => <option key={k.id} value={k.id}>{k.label}{k.kind === 'text' && k.enter ? '（含回车）' : ''}</option>)}
        </select></label>)}</div>
    {error && <p role="alert">{error}</p>}
    <footer><button className="secondary" onClick={() => setItems(defaults)}>恢复默认</button>
      <button className="primary" onClick={() => {
        try { localStorage.setItem(storage, JSON.stringify(items.map(k => k.id))); edit(false); }
        catch { report('保存失败，请检查本地存储'); }
      }}>保存轮盘</button></footer>
  </Dialog>;
  return <div className="wheel-backdrop" role="group" aria-label="终端按键轮盘"
    onPointerDown={e => { e.preventDefault(); if (e.target === e.currentTarget) dismiss(); }}
    onContextMenu={e => e.preventDefault()}>
    <div className="wheel-dial">
      {items.map((key, i) => {
        const angle = i * Math.PI / 3;
        return <button key={i} className={'wheel-key' + (aim === i ? ' aimed' : '')}
          style={{ left: 50 + 50 * Math.sin(angle) + '%', top: 50 - 50 * Math.cos(angle) + '%' }}
          onClick={() => fire(i)} title={key.label}>{key.label}</button>;
      })}
      <button className="wheel-hub" ref={hub} aria-label="按住滑动选择按键" onPointerDown={e => {
        e.currentTarget.setPointerCapture(e.pointerId); drag.current = { id: e.pointerId, fromHub: true, moved: false };
      }}><Hand size={20}/>{aim < 0 ? '按住滑动' : items[aim].label}</button>
    </div>
    <button className="wheel-settings" aria-label="自定义拇指轮盘" onClick={() => edit(true)}><Settings2 size={18}/></button>
    <button className="wheel-close" aria-label="关闭轮盘" onClick={dismiss}><X size={20}/></button>
  </div>;
}
