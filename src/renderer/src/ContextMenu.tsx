import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export type MenuPosition = { x: number; y: number };

export function ContextMenu({ title, position, close, children }: {
  title: string; position: MenuPosition; close: () => void; children: ReactNode;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const dismiss = useRef(close);
  dismiss.current = close;
  useLayoutEffect(() => {
    const element = menu.current!;
    const previous = document.activeElement;
    const buttons = Array.from(element.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    element.style.left = Math.max(6, Math.min(position.x, window.innerWidth - element.offsetWidth - 6)) + 'px';
    element.style.top = Math.max(6, Math.min(position.y, window.innerHeight - element.offsetHeight - 6)) + 'px';
    buttons[0]?.focus({ preventScroll: true });
    const hide = () => dismiss.current();
    const outside = (event: Event) => { if (!(event.target instanceof Node) || !element.contains(event.target)) hide(); };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault(); hide();
        if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
      } else if (buttons.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus();
      }
    };
    const controller = new AbortController();
    const options = { signal: controller.signal };
    document.addEventListener('pointerdown', outside, options);
    document.addEventListener('focusin', outside, options);
    document.addEventListener('keydown', key, options);
    window.addEventListener('resize', hide, options);
    window.addEventListener('blur', hide, options);
    window.addEventListener('scroll', outside, { ...options, capture: true });
    return () => controller.abort();
  }, [position]);
  return createPortal(<div ref={menu} className="tab-context-menu" role="menu" aria-label={title}
    onContextMenu={event => event.preventDefault()} onClick={close}>{children}</div>, document.body);
}
