import type { Snapshot } from './CopyMode';

// Android WebViews differ in the order of pointer, touch and native
// context-menu events. A single gesture may open copy mode at most once.
export function bindLongPress(surface: HTMLElement, signal: AbortSignal,
  capture: (x: number, y: number) => Snapshot, open: (data: Snapshot) => void) {
  const options = { capture: true, signal };
  let press: { x: number; y: number; data: Snapshot } | undefined;
  let pointer: number | undefined;
  let timer: number | undefined;
  let opened = false;
  let suppressUntil = 0;
  let multi = false;

  function cancel() {
    clearTimeout(timer);
    press = undefined;
  }
  function trigger() {
    if (!press || opened || multi) return;
    const { data } = press;
    cancel();
    opened = true;
    suppressUntil = performance.now() + 800;
    open({ ...data, touch: true });
  }
  function begin(x: number, y: number) {
    if (press || multi || opened) return;
    // Snapshot at finger-down, before an app can replace the touched line
    // or a keyboard/viewport resize can move it to another row.
    press = { x, y, data: capture(x, y) };
    timer = window.setTimeout(trigger, 420);
  }
  function move(x: number, y: number) {
    if (press && Math.hypot(press.x - x, press.y - y) > 12) cancel();
  }
  function finish() {
    cancel();
    pointer = undefined;
    multi = false;
    if (opened) suppressUntil = performance.now() + 500;
    opened = false;
  }

  surface.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    if (!e.isPrimary && pointer !== undefined) { multi = true; cancel(); return; }
    pointer = e.pointerId;
    begin(e.clientX, e.clientY);
  }, options);
  surface.addEventListener('pointermove', e => {
    if (e.pointerId === pointer) move(e.clientX, e.clientY);
  }, options);
  for (const type of ['pointerup', 'pointercancel'] as const) {
    surface.addEventListener(type, e => { if (e.pointerId === pointer) finish(); }, options);
  }
  surface.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) { multi = true; cancel(); return; }
    begin(e.touches[0].clientX, e.touches[0].clientY);
  }, { ...options, passive: true });
  surface.addEventListener('touchmove', e => {
    if (opened) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (e.touches.length !== 1) cancel();
    else move(e.touches[0].clientX, e.touches[0].clientY);
  }, { ...options, passive: false });
  surface.addEventListener('touchend', e => {
    if (opened || performance.now() < suppressUntil) e.preventDefault();
    if (!e.touches.length) finish();
  }, { ...options, passive: false });
  surface.addEventListener('touchcancel', finish, options);
  window.addEventListener('blur', finish, options);
  signal.addEventListener('abort', finish, { once: true });
  return (event: MouseEvent) => {
    if (press) trigger();
    return opened || multi || performance.now() < suppressUntil || (event as PointerEvent).pointerType === 'touch';
  };
}
