import type { Terminal } from '@xterm/xterm';
import { terminalSignal } from './activity';
import { practicing } from './guide/events';

// Share only status codes with the workspace, including for a detached terminal.
// Ignore remote-controlled notification titles, URLs and arbitrary text.
export function bindTerminalAlerts(t: Terminal, id: string) {
  const channel = practicing || typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('nohop:activity');
  const detached = new URLSearchParams(location.search).has('terminal');
  const focus = () => channel?.postMessage({ id, focused: document.hasFocus() });
  if (detached) {
    window.addEventListener('focus', focus);
    window.addEventListener('blur', focus);
    focus();
  }
  let stopped = false, last = -Infinity;
  function signal(code: number, data: string) {
    if (stopped || alerts.replay || performance.now() - last < 1000) return;
    const phase = terminalSignal(code, data);
    if (phase) { last = performance.now(); channel?.postMessage({ id, phase }); }
  }
  const handles = [9, 777].map(code => t.parser.registerOscHandler(code, data => { signal(code, data); return false; }));
  handles.push(t.onBell(() => signal(7, '')));
  const alerts = {
    replay: false,
    stop() { stopped = true; },
    dispose() {
      if (detached) {
        window.removeEventListener('focus', focus);
        window.removeEventListener('blur', focus);
        channel?.postMessage({ id, focused: false });
      }
      channel?.close();
      handles.forEach(handle => handle.dispose());
    },
  };
  return alerts;
}
