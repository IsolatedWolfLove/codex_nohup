// Limit feedback to ordinary controls. In particular, keep xterm, selection
// handles, drag targets, the window frame and destructive actions untouched.
const controls = [
  '.primary', '.secondary', '.icon', '.entry-points button', '.hero-actions button',
  '.pin-host', '.filter-pins', '.host-view button', '.theme-setting button', '.layout-toolbar > button',
  '.segments button', '.mobile-keys button', '.key-grid button', '.island-actions button', '.island-toggle',
  '.workspace-studio nav button', '.map-path button', '.output-actions button',
].join(',');

export function bindButtonEffects() {
  const running = new Map<HTMLButtonElement, Animation>();
  function press(event: MouseEvent) {
    // Listen for click in capture so keyboard and pointer activation share one
    // path. Never move the hit area between pointerdown and pointerup.
    const button = event.target instanceof Element && event.target.closest('button');
    if (!button || event.button || !button.matches(controls) ||
        button.matches(':disabled, .danger, .wheel-trigger, [aria-disabled=true]') ||
        button.closest('.window-controls, .drag-alert, [inert]') || !button.animate) return;
    // Keyboard activation needs no synchronous layout measurement.
    const rect = event.detail ? button.getBoundingClientRect() : undefined;
    const origin = rect ? (event.clientX - rect.left) + 'px ' + (event.clientY - rect.top) + 'px' : '50% 50%';
    button.style.setProperty('--press-at', origin);
    button.dataset.pulse = '';
    const large = button.matches('.island-toggle') || (rect?.width ?? 0) > 300;
    const quick = button.closest('.mobile-keys, .key-grid, .segments');
    const frames = large ? ['1', '.993', '1'] : quick ? ['1', '.92', '1.03', '1'] :
      ['1', '1.035 .89', '.971 1.065', '1.015 .979', '1'];
    const previous = running.get(button);
    previous?.cancel();
    const bounce = button.animate(frames.map(scale => ({ scale })), {
      duration: quick ? 185 : 380, easing: 'ease-out',
    });
    running.set(button, bounce);
    bounce.onfinish = bounce.oncancel = () => {
      if (running.get(button) !== bounce) return;
      running.delete(button);
      button.style.removeProperty('--press-at');
      delete button.dataset.pulse;
    };
  }
  document.addEventListener('click', press, true);
  return () => {
    document.removeEventListener('click', press, true);
    for (const animation of running.values()) animation.cancel();
  };
}

// Share one frame across controls. Pointer movement never sets React
// state and touch scrolling doesn't request a frame.
let frame = 0;
export function trackLight({ pointerType, buttons, currentTarget: card, clientX, clientY }: React.PointerEvent<HTMLElement>) {
  if (pointerType !== 'mouse' || buttons || !document.documentElement.hasAttribute('data-effects')) return;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    if (!card.isConnected || !card.matches(':hover') || card.matches('.connecting, :disabled')) return;
    const box = card.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const x = clientX - box.left, y = clientY - box.top;
    card.style.setProperty('--spot', x + 'px ' + y + 'px');
    if (!card.matches('.host-grid .host-item, .studio-card')) return;
    card.style.setProperty('--pitch', (0.5 - y / box.height) * 8 + 'deg');
    card.style.setProperty('--yaw', (x / box.width - 0.5) * 7 + 'deg');
  });
}
