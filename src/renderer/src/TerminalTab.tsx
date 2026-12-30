import { createPortal } from 'react-dom';
import { practicing } from './guide/events';
import { allowPreview, TabPreview } from './TabPreview';
import { haptic } from './feedback';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Pencil, Trash2, X, CopyX } from 'lucide-react';
import { groupColor } from './TabEditor';
import { ContextMenu, type MenuPosition } from './ContextMenu';
import { createTabDrag } from './tab-drag';

export function TerminalTab({ previewId, label, children, group, active, enabled, onEdit, onDetach, onClose, onCloseOthers, onKill }: {
  previewId?: string; label: string; children: ReactNode; group?: string; active: boolean; enabled: boolean;
  onEdit: () => void; onDetach: () => void; onClose: () => void; onCloseOthers?: () => void; onKill: () => void;
}) {
  const [menu, setMenu] = useState<MenuPosition>();
  const [peek, setPeek] = useState<MenuPosition>();
  const hold = useRef<number>(undefined);
  const pendingTap = useRef<AbortController>(undefined);
  useEffect(() => () => pendingTap.current?.abort(), []);
  const clear = () => { clearTimeout(hold.current); hold.current = undefined; };
  useEffect(() => clear, []);
  useEffect(() => {
    if (!peek) return;
    const close = () => setPeek(undefined);
    window.addEventListener('keydown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('keydown', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('blur', close);
    };
  }, [peek]);
  function touchMenu(x: number, y: number) {
    clear(); setPeek(undefined);
    // A synthesized touch click can be retargeted to the new menu under
    // the finger, even when the original tab handled pointerdown.
    pendingTap.current?.abort();
    const controller = pendingTap.current = new AbortController();
    const options = { capture: true, once: true, signal: controller.signal };
    const release = () => controller.abort();
    window.addEventListener('click', event => {
      if (event.detail) { event.preventDefault(); event.stopPropagation(); }
      release();
    }, options);
    window.addEventListener('pointerdown', release, options);
    window.addEventListener('keydown', release, options);
    setMenu({ x, y }); haptic('select');
  }
  const callback = useRef(onDetach); callback.current = onDetach;
  const drag = useRef<ReturnType<typeof createTabDrag> | null>(null);
  if (!drag.current) drag.current = createTabDrag(() => callback.current());
  return <><div onContextMenu={event => {
    event.preventDefault(); event.stopPropagation();
    if (event.nativeEvent instanceof PointerEvent && event.nativeEvent.pointerType === 'touch') {
      if (menu) return;
      touchMenu(event.clientX, event.clientY); return;
    }
    clear(); setPeek(undefined); drag.current!.cancel();
    setMenu({ x: event.clientX, y: event.clientY });
  }} className={`terminal-tab ${active ? 'active' : ''}`} style={group ? { borderBottom: '2px solid ' + groupColor(group) } : undefined}
    onPointerEnter={e => {
      if (!previewId || e.pointerType !== 'mouse' || e.buttons || !allowPreview()) return;
      const el = e.currentTarget;
      clear();
      hold.current = window.setTimeout(() => {
        if (!el.isConnected || !el.matches(':hover') || document.querySelector('dialog[open], .tab-context-menu')) return;
        const r = el.getBoundingClientRect();
        setPeek({ x: Math.max(6, Math.min(innerWidth - 318, r.left)), y: r.bottom + 6 });
      }, 360);
    }}
    onPointerLeave={() => { clear(); setPeek(undefined); }}
    onPointerDown={event => {
      clear(); setPeek(undefined);
      if (event.pointerType === 'touch' && event.isPrimary && (event.target as Element).closest('.tab-select')) {
        event.preventDefault();
        const { clientX, clientY } = event;
        hold.current = window.setTimeout(() => touchMenu(clientX, clientY), 460);
      }
      if (!enabled || event.pointerType === 'touch' || event.button !== 0 || (event.target as HTMLElement).closest('.tab-action')) return;
      const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
      drag.current!.start(event.pointerId, event.clientX, event.clientY, bounds);
      event.currentTarget.querySelector('.tab-select')?.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => drag.current!.move(event.pointerId, event.clientX, event.clientY)}
    onPointerUp={event => {
      clear();
      drag.current!.move(event.pointerId, event.clientX, event.clientY);
      drag.current!.cancel();
      const target = event.currentTarget.querySelector('.tab-select');
      if (target?.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
    }}
    onPointerCancel={() => { clear(); drag.current!.cancel(); }}
    onLostPointerCapture={() => drag.current!.cancel()}
    onClickCapture={event => { if (drag.current!.suppressClick() && !(event.target as HTMLElement).closest('.tab-action')) { event.preventDefault(); event.stopPropagation(); } }}
  >{children}</div>
  {peek && previewId && createPortal(<div className="tab-float" style={{ left: peek.x, top: peek.y }}>
    <TabPreview id={previewId} label={label}/></div>, document.body)}
  {menu && <ContextMenu position={menu} title="标签操作" close={() => setMenu(undefined)}>
    {previewId && allowPreview() && <TabPreview id={previewId} label={label}/>}
    <button type="button" role="menuitem" onClick={onEdit}><Pencil size={15}/>标签命名与分组</button>
    {import.meta.env.MODE !== 'android' && !practicing && <button type="button" role="menuitem" disabled={!enabled} onClick={onDetach}><ArrowUpRight size={15}/>脱出为独立窗口</button>}
    <button type="button" role="menuitem" onClick={onClose}><X size={15}/>关闭标签，保留会话</button>
    <button type="button" role="menuitem" disabled={!onCloseOthers} onClick={onCloseOthers}><CopyX size={15}/>关闭其他标签页</button>
    <button type="button" role="menuitem" className="danger" onClick={onKill}><Trash2 size={15}/>终止会话和进程…</button>
  </ContextMenu>}</>;
}
