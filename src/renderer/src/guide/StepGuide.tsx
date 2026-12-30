import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, GripVertical, MousePointer2 } from 'lucide-react';
import { actionEvent, mobile } from './events';
import { chapter, numberOf, type Step } from './chapters';
import type { Position } from './progress';

interface Props {
  position: Position;
  frame?: HTMLIFrameElement;
  back(): void;
  next(): void;
  skip(): void;
  skipAll(): void;
  restart(): void;
  exit(): void;
}
type Target = {
  box: { left: number; top: number; width: number; height: number };
  surface: boolean;
  shortcut: boolean;
  form: boolean;
  vertical: boolean;
  route: string;
};

function visible(doc: Document, selector: string) {
  return [...doc.querySelectorAll<HTMLElement>(selector)].find(el =>
    el.getClientRects().length && !el.closest('[inert]') && !el.matches(':disabled'));
}

function locate(doc: Document, step: Step, position: Position) {
  if (position.real && position.id >= 11 && !mobile) return;
  const modal = [...doc.querySelectorAll<HTMLDialogElement>('dialog[open]:not(.guide-dialog)')].at(-1);
  const find = (selector: string) => {
    const el = visible(doc, selector);
    if (el && (!modal || modal.contains(el))) return el;
  };
  for (let i = step.path.length - 1; i >= 0; i--) {
    const el = find(step.path[i]);
    if (el) {
      if (step.action === 'host-saved' || (position.id === 11 && step.id === 'auth')) {
        const form = el.closest('form');
        const command = form?.querySelector<HTMLInputElement>('input[name=command]');
        if (command && (position.real ? command.value.trim() : command.value.trim() === 'ssh demo@dev-server')) {
          const alias = form?.querySelector<HTMLInputElement>('input[name=alias]');
          const key = form?.querySelector<HTMLSelectElement>('select[name=key]');
          if (alias && !alias.value.trim()) return { el: alias, route: '' };
          if (!alias && key && !key.value) return { el: key, route: '' };
          const submit = form?.querySelector<HTMLElement>(alias ? 'button[value=save]' : '.primary');
          if (submit) return { el: submit, route: '' };
        }
      }
      return { el, route: i === step.path.length - 1 || el.matches('.transfer-item, .island-toggle, .composer textarea, .conversation-summary button') ? '' : '请先打开高亮的入口。' };
    }
  }
  if (modal) {
    const el = modal.querySelector<HTMLElement>('header button[aria-label^="关闭"],header button[aria-label="退出复制模式"]');
    if (el) return { el, route: '请先关闭当前窗口。' };
  }
  const center = position.id === 1 || position.id === 11 && ['keys','inspect','quick','auth'].includes(step.id);
  const side = center || step.path.some(s => /断开连接|对话分组/.test(s));
  if (center) {
    const el = find('.side-heading .secondary');
    if (el) return { el, route: '请先打开连接中心。' };
  }
  if (side) {
    const el = find('.tab-bar .mobile-menu, .desktop-toggle[aria-expanded=false]');
    if (el) return { el, route: '请先展开服务器和会话侧栏。' };
  }
  const compact = find('.tab-bar .compact-toggle[aria-expanded=false]');
  if (compact) return { el: compact, route: '请先展开工具栏。' };
  if (position.real) {
    const el = find('.hero-actions .back, .host-card, .entry-points .primary');
    if (el) return { el, route: '请先连接自己的测试主机或返回工作区。' };
    const start = find('.workspace-start [data-guide=session], .workspace-start [data-guide=new]');
    if (start) return { el: start, route: '请先进入一个测试会话。' };
  }
}

// Listen only while a lesson is active. The spotlight is a non-interactive
// overlay in the parent, so it never forwards clicks or covers a native dialog.
function useTarget(step: Step, props: Props) {
  const { frame, position } = props;
  const [target, update] = useState<Target>();
  const [layer, setLayer] = useState<HTMLElement>();
  const next = useRef(props.next);
  next.current = props.next;
  useLayoutEffect(() => {
    const doc = frame ? frame.contentDocument : document;
    const win = doc?.defaultView;
    if (!doc || !win) return;
    let last: HTMLElement | undefined;
    let pending = 0;
    let done = false;
    let previous = '';
    const advance = () => { if (!done) { done = true; next.current(); } };
    const measure = () => {
      pending = 0;
      if (!frame) {
        const active = [...doc.querySelectorAll<HTMLDialogElement>('dialog[open]:not(.guide-dialog)')].at(-1);
        setLayer(active || doc.body);
      }
      const found = locate(doc, step, position);
      if (!found) { previous = ''; last = undefined; update(undefined); return; }
      const { el, route } = found;
      if (last !== el) {
        last = el;
        el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      }
      const rect = el.getBoundingClientRect();
      const offset = frame?.getBoundingClientRect();
      const width = Math.min(rect.width, win.innerWidth);
      const height = Math.min(rect.height, win.innerHeight);
      const x = Math.max(rect.left, 0) + (offset?.left ?? 0);
      const y = Math.max(rect.top, 0) + (offset?.top ?? 0);
      const origin = frame?.closest('dialog')?.getBoundingClientRect();
      const box = { left: x - (origin?.left ?? 0) - 3, top: y - (origin?.top ?? 0) - 3, width: width + 6, height: height + 6 };
      const surface = el.matches('.terminal-surface,.text-editor');
      const value = { box, route, surface, shortcut: !!el.closest('.mobile-keys'),
        form: !!el.closest('form, .composer, .shortcuts-modal, .credential-modal, .file-preview-modal, [aria-label="核对历史命令"]'),
        vertical: el.getAttribute('aria-orientation') === 'horizontal' || el.classList.contains('wheel-hub') };
      const key = JSON.stringify(value);
      if (key !== previous) { previous = key; update(value); }
    };
    const schedule = () => { if (!pending) pending = requestAnimationFrame(measure); };
    const observer = new MutationObserver(schedule);
    observer.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open','disabled','hidden','class','aria-expanded','aria-valuenow'] });
    // Rotation and the IME can move the same control outside a scrollable
    // dialog. Recheck its visibility even when the element didn't change.
    const refit = () => { last = undefined; schedule(); };
    const sizes = new ResizeObserver(refit);
    sizes.observe(doc.documentElement);
    if (frame) sizes.observe(frame);
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const selector = step.path.at(-1)!;
    doc.addEventListener('click', event => {
      if (!step.action && !step.check && !step.input && (event.target as Element)?.closest?.(selector)) advance();
    }, options);
    doc.addEventListener('input', event => {
      schedule();
      const input = event.target as HTMLInputElement;
      if (step.input && input.matches(selector) && input.value.trim()) advance();
    }, options);
    doc.addEventListener(actionEvent, event => {
      if (step.action && (event as CustomEvent).detail === step.action) advance();
    }, options);
    if (position.real) doc.addEventListener('keydown', e => {
      if (e.isComposing || !(e.target as Element)?.closest?.('.terminal-surface')) return;
      if ((step.action === 'enter' && e.key === 'Enter') ||
        (step.action === 'interrupt' && e.ctrlKey && e.key.toLowerCase() === 'c')) advance();
    }, options);
    doc.addEventListener('scroll', schedule, options);
    doc.addEventListener('transitionend', schedule, options);
    doc.addEventListener('animationend', schedule, options);
    window.addEventListener('resize', refit, options);
    window.visualViewport?.addEventListener('resize', refit, options);
    measure();
    return () => {
      observer.disconnect(); sizes.disconnect(); controller.abort(); cancelAnimationFrame(pending);
    };
  }, [frame, position.id, position.index, position.real]);
  return { target, layer };
}

// The card and spotlight share coordinates in the parent layer. Moving the
// card must never resize the iframe or change the terminal's row/column count.
function useFloatingTip(target?: Target, layer?: HTMLElement) {
  const ref = useRef<HTMLElement>(null);
  const drag = useRef<{ id: number; x: number; y: number }>(undefined);
  function position(manual?: { left: number; top: number }) {
    const card = ref.current;
    const parent = card?.parentElement;
    if (!card || !parent) return;
    const gap = parent.clientWidth < 900 ? 10 : 16;
    const top = (parent.querySelector<HTMLElement>('.practice-header')?.offsetHeight || 0) + gap;
    const bottom = parent.clientHeight - gap;
    const right = parent.clientWidth - card.offsetWidth - gap;
    const box = target?.box;
    // In landscape, keep the left-aligned values visible for review.
    const leftSide = box && !target.form && !target.surface && box.left + box.width / 2 > parent.clientWidth / 2;
    const left = manual?.left ?? (leftSide ? gap : right);
    const above = box && !target.surface && box.top + box.height / 2 > (top + bottom) / 2;
    const overlaps = box && left < box.left + box.width + gap && left + card.offsetWidth > box.left - gap;
    let limit = bottom - top;
    if (box && overlaps && !target.surface) {
      const room = above ? box.top - gap - top : bottom - box.top - box.height - gap;
      if (room >= 80) limit = room;
    }
    card.style.maxHeight = Math.max(44, limit) + 'px';
    // A shortcut at the bottom leaves the first lines of output above it.
    const y = target?.shortcut ? target.box.top - gap - card.offsetHeight
      : above ? top : bottom - card.offsetHeight;
    card.style.left = Math.max(gap, Math.min(right, left)) + 'px';
    card.style.top = Math.max(top, Math.min(bottom - card.offsetHeight, manual?.top ?? y)) + 'px';
  }
  useLayoutEffect(() => {
    const card = ref.current;
    if (!card) return;
    const observer = new ResizeObserver(() => position());
    observer.observe(card);
    observer.observe(card.parentElement!);
    position();
    return () => observer.disconnect();
  }, [target, layer]);
  return { ref, handle: {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest('button')) return;
      const card = ref.current!;
      drag.current = { id: event.pointerId, x: event.clientX - card.offsetLeft, y: event.clientY - card.offsetTop };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const start = drag.current;
      if (start?.id === event.pointerId) position({ left: event.clientX - start.x, top: event.clientY - start.y });
    },
    onLostPointerCapture() { drag.current = undefined; },
  } };
}

// A real modal makes the rest of its document inert. Put the guide inside
// it and use the top layer to avoid clipping by the dialog's scroll area.
function RealLayer({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    element.showPopover?.();
    return () => element.hidePopover?.();
  }, []);
  return <div className="guide-real" ref={ref} popover="manual">{children}</div>;
}

export function StepGuide(props: Props) {
  const { position, frame } = props;
  const { id, index, real } = position;
  const lesson = chapter(id, real);
  const step = lesson.steps[index];
  const { target, layer } = useTarget(step, props);
  const [compact, collapse] = useState(false);
  const [incorrect, retry] = useState(false);
  const phone = mobile || id > 10;
  const external = real && !mobile && id > 10;
  const shown = !external && target;
  const tip = useFloatingTip(shown || undefined, layer);
  const ui = <>
    {shown && <div aria-hidden className={'guide-spot' + (phone ? ' touch' : '') +
      (step.drag && !shown.route ? ' drag' + (shown.vertical ? ' vertical' : '') : '')} style={shown.box}>
      <i>{!phone && <MousePointer2 size={22} fill="currentColor"/>}</i>
    </div>}
    <section ref={tip.ref} className={'guide-tip' + (compact ? ' compact' : '')}
      aria-label="操作引导" data-step={step.id} data-chapter={id}>
      <div className="guide-count" title="拖动提示卡" {...tip.handle}>
        <GripVertical size={15} aria-hidden/>
        <strong>{real && '真实环境 · '}{numberOf(id)}　{lesson.title}</strong>
        <span>{index + 1} / {lesson.steps.length}</span>
        <button aria-label={compact ? '展开提示' : '收起提示'} aria-expanded={!compact} onClick={() => collapse(!compact)}>
          {compact ? <ChevronUp size={17}/> : <ChevronDown size={17}/>}</button>
      </div>
      {!compact && <>
        <div aria-live="polite">
          <h3>{step.title}</h3>
          <p>{external ? '请在 Android 设备上操作。' + step.hint : (shown && shown.route) || step.hint}</p>
        </div>
        {step.check === 'pid' ? <div className="guide-quiz">
          {[2814, 2841, 2481].map(pid => <button key={pid} onClick={() => pid === 2841 ? props.next() : retry(true)}>{pid}</button>)}
          {incorrect && <small role="status">请再核对 PID 列。</small>}
        </div> : step.check === 'loss' ? <button className="secondary" disabled={!target || !!target.route} onClick={() => {
          frame?.contentDocument?.dispatchEvent(new Event('nohop:practice-loss')); props.next();
        }}>模拟断线</button> : (step.check || real) &&
          <button className="secondary" disabled={!real && step.id === 'search' && (!shown || !!shown.route)}
            onClick={props.next}>{step.check || '已在设备上完成'}</button>}
        <nav aria-label="引导控制">
          <button disabled={!index} onClick={props.back}>上一步</button>
          <button onClick={props.restart}>重新学习</button>
          <button onClick={props.skip}>跳过本节</button>
          <button onClick={props.skipAll}>全部跳过</button>
          <button onClick={props.exit}>暂时退出</button>
        </nav>
      </>}
    </section>
  </>;
  return frame ? ui : layer ? createPortal(<RealLayer>{ui}</RealLayer>, layer) : null;
}
