// A session choice or retry can disappear in the same frame as the click.
// Leave one light ring above the new page without delaying navigation.
export function bindButtonEffects() {
  const running = new Map<HTMLButtonElement, Animation>();
  let echo: HTMLElement | undefined;
  function ripple(x: number, y: number) {
    echo?.remove();
    const ring = document.createElement('i');
    ring.className = 'press-echo';
    ring.setAttribute('aria-hidden', 'true');
    ring.style.left = x + 'px';
    ring.style.top = y + 'px';
    ring.addEventListener('animationend', () => ring.remove());
    ring.addEventListener('animationcancel', () => ring.remove());
    document.body.appendChild(ring);
    // Native modal dialogs sit above every z-index. A noninteractive manual
    // popover keeps the ring visible through a form submit or dialog close.
    if (document.activeElement?.closest('dialog[open]') && typeof ring.showPopover === 'function') {
      ring.popover = 'manual';
      ring.showPopover();
    }
    echo = ring;
  }
  function press(event: MouseEvent) {
    // Bubble so a cancelled tab drag or island drop cannot look like a click.
    // The composed path survives React replacing the source view.
    if (document.documentElement.hasAttribute('data-busy')) return;
    const button = event.composedPath().find(node => node instanceof HTMLButtonElement);
    if (!(button instanceof HTMLButtonElement) || event.button || !button.animate ||
        button.matches('.danger, .danger-action, .wheel-trigger, .sidebar-shade, [aria-disabled=true]') ||
        button.closest('.window-controls, .drag-alert, .wheel-dial, .output-timeline, .xterm')) return;
    const quick = button.closest('.mobile-keys, .key-grid, .segments');
    // Keyboard activation and rapid shortcut taps need no layout read.
    const rect = event.detail && !quick && button.isConnected ? button.getBoundingClientRect() : undefined;
    if (event.detail && !quick) ripple(event.clientX, event.clientY);
    if (!button.isConnected || (rect && !rect.width)) return;
    const origin = rect ? (event.clientX - rect.left) + 'px ' + (event.clientY - rect.top) + 'px' : '50% 50%';
    button.style.setProperty('--press-at', origin);
    button.dataset.pulse = '';
    const large = button.matches('.island-toggle, .host-card, .studio-card, .row-main, .tab-select, [role=option]') || (rect?.width ?? 0) > 300;
    const frames = large ? ['1', '.975 .925', '1.003 1.03', '1'] : quick ? ['1', '.92', '1.03', '1'] :
      ['1', '1.035 .89', '.971 1.065', '1.015 .979', '1'];
    const previous = running.get(button);
    previous?.cancel();
    const strength = Number(document.documentElement.style.getPropertyValue('--strength') || 1);
    const bounce = button.animate(frames.map(f => ({ scale: f.split(' ').map(n => 1 + (+n - 1) * strength).join(' ') })), {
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
  document.addEventListener('click', press);
  return () => {
    document.removeEventListener('click', press);
    echo?.remove();
    for (const animation of running.values()) animation.cancel();
  };
}

// Share one frame across controls. Pointer movement never sets React
// state and touch scrolling doesn't request a frame.
let frame = 0;
export function trackLight({ pointerType, buttons, currentTarget: card, clientX, clientY }: Pick<React.PointerEvent<HTMLElement>, 'pointerType' | 'clientX' | 'clientY' | 'buttons' | 'currentTarget'>) {
  if (pointerType !== 'mouse' || buttons || document.documentElement.hasAttribute('data-busy') || !document.documentElement.hasAttribute('data-effects')) return;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    if (!card.isConnected || !card.matches(':hover') || card.matches('.connecting, :disabled')) return;
    const box = card.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const x = clientX - box.left, y = clientY - box.top;
    card.style.setProperty('--spot', x + 'px ' + y + 'px');
    if (card.matches('button:not(.studio-card)')) {
      card.style.setProperty('--mag-x', (x / box.width - .5) * 7 + 'px');
      card.style.setProperty('--mag-y', (y / box.height - .5) * 6 + 'px');
    }
    if (!card.matches('.host-grid .host-item, .studio-card')) return;
    card.style.setProperty('--pitch', (0.5 - y / box.height) * 8 + 'deg');
    card.style.setProperty('--yaw', (x / box.width - 0.5) * 7 + 'deg');
  });
}

// Carry only the host badge into the sidebar. No page snapshots, and no
// transition is held open across the asynchronous SSH handshake.
export function hostOrigin() {
  if (!document.documentElement.hasAttribute('data-effects')) return;
  const source = document.querySelector('.host-card:focus .host-icon, .host-card:hover .host-icon');
  if (!source) return;
  const rect = source.getBoundingClientRect();
  return () => requestAnimationFrame(() => {
    const dest = document.querySelector('.server-row.selected .row-main svg, .session-launcher .server-icon');
    if (!dest || !document.documentElement.hasAttribute('data-effects') || document.documentElement.hasAttribute('data-busy')) return;
    const end = dest.getBoundingClientRect();
    if (!end.width) return;
    const badge = source.cloneNode(true) as HTMLElement;
    badge.className = 'host-flight';
    badge.setAttribute('aria-hidden', 'true');
    document.body.appendChild(badge);
    const transform = (r: DOMRect) => 'translate(' + (r.x + r.width / 2) + 'px,' + (r.y + r.height / 2) + 'px)';
    const flight = badge.animate([{ transform: transform(rect) }, { transform: transform(end) + ' scale(.5)', opacity: .1 }],
      { duration: 360, easing: 'cubic-bezier(.2,.6,.2,1)' });
    flight.onfinish = flight.oncancel = () => badge.remove();
  });
}
