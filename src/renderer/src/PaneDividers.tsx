import { useRef } from 'react';
import { resizePair, type Divider, type PaneView } from './panes';
import { haptic } from './feedback';
import { guideAction } from './guide/events';

export function PaneDividers({ view, handles, commit }: { view: PaneView; handles: Divider[]; commit: (next: PaneView) => void }) {
  const drag = useRef<{ origin: number; pixels: number; root: PaneView['root']; value: number; pointer: number }>(undefined);
  return handles.map(d => {
    const { horizontal, x, y, span, ratio } = d;
    const clamp = (v: number, pixels: number) => {
      const min = Math.min(.5, Math.max(.18, (horizontal ? 145 : 126) / pixels));
      return Math.min(1 - min, Math.max(min, v));
    };
    function apply(value: number) {
      if (value !== ratio) { commit(resizePair(view, d, value)); guideAction('resized'); }
    }
    function end(el: HTMLElement, save: boolean) {
      const start = drag.current;
      drag.current = undefined;
      el.classList.remove('dragging', 'snapped');
      el.style.removeProperty('translate');
      if (!start || !save || start.root !== view.root) return;
      apply(start.value);
      if (document.documentElement.hasAttribute('data-effects')) {
        el.animate([{ scale: horizontal ? '1 1.6' : '1.6 1' }, { scale: '1' }], { duration: 210, easing: 'ease-out' });
      }
    }
    return <div key={d.path.join('.') + ':' + d.index} className="pane-divider" role="separator" tabIndex={0}
      aria-label={horizontal ? '调整上下分屏' : '调整左右分屏'} aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      aria-valuenow={Math.round(ratio * 100)} aria-valuemin={18} aria-valuemax={82}
      style={{ left: x * 100 + '%', top: y * 100 + '%', [horizontal ? 'width' : 'height']: span * 100 + '%' }}
      onDoubleClick={() => apply(.5)}
      onKeyDown={e => {
        const key = horizontal ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
        if (!key.includes(e.key) && e.key !== 'Enter') return;
        e.preventDefault();
        const rect = e.currentTarget.parentElement!.getBoundingClientRect();
        apply(e.key === 'Enter' ? .5 : clamp(ratio + (e.key === key[0] ? -.05 : .05), d.pair * (horizontal ? rect.height : rect.width)));
      }}
      onPointerDown={e => {
        if (e.button || !e.isPrimary || drag.current) return;
        const el = e.currentTarget;
        const rect = el.parentElement!.getBoundingClientRect();
        drag.current = { pointer: e.pointerId, root: view.root, origin: horizontal ? e.clientY : e.clientX,
          pixels: d.pair * (horizontal ? rect.height : rect.width), value: ratio };
        el.setPointerCapture(e.pointerId);
        el.classList.add('dragging');
      }}
      onPointerMove={e => {
        const start = drag.current;
        if (!start || e.pointerId !== start.pointer) return;
        const raw = ratio + ((horizontal ? e.clientY : e.clientX) - start.origin) / start.pixels;
        const snap = Math.abs(raw - .5) * start.pixels < 10;
        if (snap && start.value !== .5) haptic('select');
        start.value = snap ? .5 : clamp(raw, start.pixels);
        const delta = (start.value - ratio) * start.pixels + 'px';
        e.currentTarget.classList.toggle('snapped', snap);
        e.currentTarget.style.translate = horizontal ? '0 ' + delta : delta;
      }}
      onPointerUp={e => { if (drag.current?.pointer === e.pointerId) end(e.currentTarget, true); }}
      onLostPointerCapture={e => { if (drag.current?.pointer === e.pointerId) end(e.currentTarget, false); }}/>
  });
}
