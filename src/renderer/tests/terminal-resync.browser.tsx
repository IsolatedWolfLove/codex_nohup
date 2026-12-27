import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { TerminalEvent } from '../../shared/contracts';
import { desktop } from '../src/desktop-api';
import { TerminalView } from '../src/TerminalView';

export async function runTerminalResyncTest() {
  const { readyTerminalView, ackTerminal, resizeTerminal, writeTerminal, onTerminalEvent } = desktop;
  const runtime = window.runtime;
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  const item = { key: 'work', id: 'ssh:pty', connectionId: 'ssh', name: 'work', backend: 'local', cwd: '' };
  const views: string[] = [];
  const writes: string[] = [];
  const events = new Set<(event: TerminalEvent) => void>();
  const send = (view: string, data: string, through: number) => {
    for (const receive of [...events]) receive({ type: 'data', terminalId: item.id, view, through, data: btoa(data), replay: true });
  };
  async function until(done: () => boolean) {
    for (let i = 0; i < 80 && !done(); i++) await new Promise(requestAnimationFrame);
    if (!done()) throw Error('Terminal replay did not complete, views ' + views.length);
  }
  try {
    window.runtime = { EventsOn: () => () => {} };
    desktop.onTerminalEvent = listener => { events.add(listener); return () => { events.delete(listener); }; };
    desktop.readyTerminalView = async (id, view) => { if (id === item.id) views.push(view); };
    desktop.ackTerminal = async () => {};
    desktop.resizeTerminal = async () => {};
    desktop.writeTerminal = async (_, data) => { writes.push(data); };
    flushSync(() => root.render(<TerminalView item={item} active focused onFocus={() => {}} renderer="dom"
      server="server" scope="fixture" predictionEnabled={false}/>));
    await until(() => views.length === 1);
    // Trigger the same lost-packet path as the gap timer without sleeping.
    const gap = 'x'.repeat(512 * 1024 + 1);
    send(views[0], gap, gap.length + 1);
    await until(() => views.length === 2);
    if (views[0] === views[1]) throw Error('Output replay reused the old view');
    send(views[0], 'unwanted', 8);
    send(views[1], 'replayed', 8);
    await until(() => !!mount.querySelector('.xterm-rows')?.textContent?.includes('replayed'));
    send(views[1], gap, gap.length + 9);
    await until(() => !!mount.querySelector('.terminal-scroll-error button'));
    if (views.length !== 2 || writes.length) throw Error('Repeated recovery or keyboard input during output replay');
    mount.querySelector<HTMLButtonElement>('.terminal-scroll-error button')!.click();
    await until(() => views.length === 3);
  } finally {
    root.unmount(); mount.remove(); window.runtime = runtime;
    Object.assign(desktop, { readyTerminalView, ackTerminal, resizeTerminal, writeTerminal, onTerminalEvent });
  }
}
