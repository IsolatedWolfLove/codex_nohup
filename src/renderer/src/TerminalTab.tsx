import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Pencil, Trash2, X } from 'lucide-react';
import { groupColor } from './TabEditor';
import { createPortal } from 'react-dom';
import { createTabDrag } from './tab-drag';

export function TerminalTab({ children, group, active, enabled, onEdit, onDetach, onClose, onKill }: {
  children: ReactNode; group?: string; active: boolean; enabled: boolean;
  onEdit: () => void; onDetach: () => void; onClose: () => void; onKill: () => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const tabRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector('button')?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setMenu(null); tabRef.current?.querySelector<HTMLButtonElement>('.tab-select')?.focus(); }
    };
    const close = () => setMenu(null);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [menu]);
  const callback = useRef(onDetach); callback.current = onDetach;
  const drag = useRef<ReturnType<typeof createTabDrag> | null>(null);
  if (!drag.current) drag.current = createTabDrag(() => callback.current());
  return <><div ref={tabRef} onContextMenu={event => {
    event.preventDefault(); event.stopPropagation();
    drag.current!.cancel();
    setMenu({ x: Math.max(8, Math.min(event.clientX, window.innerWidth - 216)), y: Math.max(8, Math.min(event.clientY, window.innerHeight - 195)) });
  }} className={`terminal-tab ${active ? 'active' : ''}`} style={group ? { borderBottom: '2px solid ' + groupColor(group) } : undefined}
    onPointerDown={event => {
      if (!enabled || event.pointerType === 'touch' || event.button !== 0 || (event.target as HTMLElement).closest('.tab-action')) return;
      const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
      drag.current!.start(event.pointerId, event.clientX, event.clientY, bounds);
      event.currentTarget.querySelector('.tab-select')?.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => drag.current!.move(event.pointerId, event.clientX, event.clientY)}
    onPointerUp={event => {
      drag.current!.move(event.pointerId, event.clientX, event.clientY);
      drag.current!.cancel();
      const target = event.currentTarget.querySelector('.tab-select');
      if (target?.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
    }}
    onPointerCancel={() => drag.current!.cancel()}
    onLostPointerCapture={() => drag.current!.cancel()}
    onClickCapture={event => { if (drag.current!.suppressClick() && !(event.target as HTMLElement).closest('.tab-action')) { event.preventDefault(); event.stopPropagation(); } }}
  >{children}</div>{menu && createPortal(<div ref={menuRef} className="tab-context-menu" role="menu" aria-label="标签操作" style={{ left: menu.x, top: menu.y }} onContextMenu={event => event.preventDefault()}>
    <button type="button" role="menuitem" onClick={() => { setMenu(null); onEdit(); }}><Pencil size={15}/>标签命名与分组</button>
    {import.meta.env.MODE !== 'android' && <button type="button" role="menuitem" disabled={!enabled} onClick={() => { setMenu(null); onDetach(); }}><ArrowUpRight size={15}/>脱出为独立窗口</button>}
    <button type="button" role="menuitem" onClick={() => { setMenu(null); onClose(); }}><X size={15}/>关闭标签，保留会话</button>
    <button type="button" role="menuitem" className="danger" onClick={() => { setMenu(null); onKill(); }}><Trash2 size={15}/>终止会话和进程…</button>
  </div>, document.body)}</>;
}
