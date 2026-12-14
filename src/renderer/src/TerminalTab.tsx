import { useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Pencil, Trash2, X } from 'lucide-react';
import { groupColor } from './TabEditor';
import { ContextMenu, type MenuPosition } from './ContextMenu';
import { createTabDrag } from './tab-drag';

export function TerminalTab({ children, group, active, enabled, onEdit, onDetach, onClose, onKill }: {
  children: ReactNode; group?: string; active: boolean; enabled: boolean;
  onEdit: () => void; onDetach: () => void; onClose: () => void; onKill: () => void;
}) {
  const [menu, setMenu] = useState<MenuPosition>();
  const callback = useRef(onDetach); callback.current = onDetach;
  const drag = useRef<ReturnType<typeof createTabDrag> | null>(null);
  if (!drag.current) drag.current = createTabDrag(() => callback.current());
  return <><div onContextMenu={event => {
    event.preventDefault(); event.stopPropagation();
    drag.current!.cancel();
    setMenu({ x: event.clientX, y: event.clientY });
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
  >{children}</div>{menu && <ContextMenu position={menu} title="标签操作" close={() => setMenu(undefined)}>
    <button type="button" role="menuitem" onClick={onEdit}><Pencil size={15}/>标签命名与分组</button>
    {import.meta.env.MODE !== 'android' && <button type="button" role="menuitem" disabled={!enabled} onClick={onDetach}><ArrowUpRight size={15}/>脱出为独立窗口</button>}
    <button type="button" role="menuitem" onClick={onClose}><X size={15}/>关闭标签，保留会话</button>
    <button type="button" role="menuitem" className="danger" onClick={onKill}><Trash2 size={15}/>终止会话和进程…</button>
  </ContextMenu>}</>;
}
