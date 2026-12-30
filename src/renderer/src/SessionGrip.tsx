import { GripVertical } from 'lucide-react';
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { haptic } from './feedback';

const motion = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const easing = 'cubic-bezier(.2,.8,.2,1)';
const glides = new WeakMap<HTMLElement, Animation>();

function resetRow(row: HTMLElement) {
  glides.get(row)?.cancel();
  glides.delete(row);
  row.classList.remove('sorting', 'lifted');
  row.style.removeProperty('translate');
}

// Finish from each row's current position, even if the user released the
// pointer halfway through a neighbour's glide. Commit the order only once.
function settle(rows: HTMLElement[], commit: () => void) {
  const tops = motion() ? rows.map(row => row.getBoundingClientRect().top) : [];
  rows.forEach(resetRow);
  flushSync(commit);
  const offsets = tops.map((top, i) => top - rows[i].getBoundingClientRect().top);
  offsets.forEach((dy, i) => {
    if (Math.abs(dy) > .5) glides.set(rows[i], rows[i].animate(
      [{ translate: '0 ' + dy + 'px' }, { translate: '0 0' }], { duration: 220, easing }));
  });
}

function siblings(button: HTMLElement) {
  const row = button.closest<HTMLElement>('.session-list > div, .session-group > .session-card')!;
  const rows = [...row.parentElement!.querySelectorAll<HTMLElement>(':scope > .session-card, :scope.session-list > div')];
  return { row, rows, from: rows.indexOf(row) };
}

export function SessionGrip({ label, move }: { label: string; move: (from: number, to: number) => void }) {
  const stop = useRef<() => void>(undefined);
  useEffect(() => () => stop.current?.(), []);
  function start(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary || stop.current) return;
    event.preventDefault();
    const button: HTMLButtonElement = event.currentTarget;
    const { rows, row, from } = siblings(button);
    const list = row.closest<HTMLElement>('.session-list')!;
    if (rows.length < 2 || list.classList.contains('reordering')) return;
    const { pointerId, clientY: startY } = event;
    button.setPointerCapture(pointerId);
    rows.forEach(resetRow);
    const boxes = rows.map(node => node.getBoundingClientRect());
    const bounds = list.getBoundingClientRect();
    const origin = boxes[from], scroll = list.scrollTop;
    const options = new AbortController();
    const { signal } = options;
    let to = from, y = startY, frame = 0;
    list.classList.add('reordering');
    rows.forEach(node => node.classList.add('sorting'));
    row.classList.add('lifted');
    haptic('select');

    function draw() {
      frame = 0;
      const edge = Math.min(44, bounds.height / 4);
      const speed = Math.min(1, Math.max(0, (y - bounds.bottom + edge) / edge))
        - Math.min(1, Math.max(0, (bounds.top + edge - y) / edge));
      if (speed) {
        const before = list.scrollTop;
        list.scrollTop += speed * 12;
        if (before !== list.scrollTop) frame = requestAnimationFrame(draw);
      }
      const delta = Math.max(boxes[0].top - origin.top,
        Math.min(boxes.at(-1)!.bottom - origin.bottom, y - startY + list.scrollTop - scroll));
      row.style.translate = '0 ' + delta + 'px';
      let target = from;
      while (target > 0 && origin.top + delta < boxes[target - 1].top + boxes[target - 1].height / 2) target--;
      while (target < rows.length - 1 && origin.bottom + delta > boxes[target + 1].top + boxes[target + 1].height / 2) target++;
      if (target === to) return;
      to = target;
      const step = origin.height + boxes[1].top - boxes[0].bottom;
      rows.forEach((node, i) => {
        if (i !== from) node.style.translate = '0 ' + (i < from && i >= to ? step : i > from && i <= to ? -step : 0) + 'px';
      });
      haptic('select');
    }
    function end(commit: boolean) {
      options.abort();
      stop.current = undefined;
      cancelAnimationFrame(frame);
      if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId);
      list.classList.remove('reordering');
      const current = siblings(button).rows;
      const unchanged = current.length === rows.length && rows.every((node, i) => current[i] === node);
      settle(rows, () => { if (commit && unchanged && to !== from) move(from, to); });
    }
    stop.current = () => {
      options.abort();
      cancelAnimationFrame(frame);
      list.classList.remove('reordering');
      rows.forEach(resetRow);
    };
    button.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return;
      y = e.clientY;
      if (!frame) frame = requestAnimationFrame(draw);
    }, { signal });
    button.addEventListener('pointerup', e => {
      if (e.pointerId !== pointerId) return;
      y = e.clientY;
      cancelAnimationFrame(frame); draw(); end(true);
    }, { signal });
    button.addEventListener('lostpointercapture', () => end(false), { signal });
    button.addEventListener('pointercancel', () => end(false), { signal });
    window.addEventListener('keydown', e => { if (e.key === 'Escape') end(false); }, { signal });
    window.addEventListener('blur', () => end(false), { signal });
  }
  return <button type="button" className="session-grip" aria-label={'调整顺序 ' + label} title="拖动排序，或按 ↑ ↓ 调整"
    onPointerDown={start} onClick={e => e.stopPropagation()} onKeyDown={e => {
      if (stop.current || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const { rows, from } = siblings(e.currentTarget);
      const to = from + (e.key === 'ArrowUp' ? -1 : 1);
      if (!rows[to]) return;
      settle(rows, () => move(from, to));
      e.currentTarget.focus({ preventScroll: true });
      e.currentTarget.scrollIntoView({ block: 'nearest' });
    }}><GripVertical size={15}/></button>;
}
