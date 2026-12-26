import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { SSHHost } from '../../shared/contracts';
import { ConnectionsPage } from '../src/ConnectionsPage';
import { WorkspaceStart } from '../src/SessionSwitcher';
import { desktop } from '../src/desktop-api';

const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
function check(value: unknown, message: string) { if (!value) throw Error(message); }

export async function runConnectionTests() {
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  const { listSSHHosts, addSSHHost } = desktop;
  const hosts: SSHHost[] = [];
  const opened: string[] = [];
  const key = (name: string, composing = false) => document.activeElement!.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, isComposing: composing, bubbles: true, cancelable: true }));
  const input = (selector: string) => mount.querySelector<HTMLInputElement>(selector)!;
  const click = async (selector: string) => {
    mount.querySelector<HTMLButtonElement>(selector)!.click();
    await frame();
  };
  const submit = async (alias: string, action: string) => {
    input('[name=alias]').value = alias;
    input('[name=command]').value = 'ssh test@example.org';
    await click(`.host-form button[value="${action}"]`);
  };

  try {
    desktop.listSSHHosts = async () => [...hosts];
    desktop.addSSHHost = async alias => {
      if (alias === 'invalid') throw Error('别名无效');
      hosts.push({ alias, host: 'example.org', port: 22 });
    };
    flushSync(() => root.render(<ConnectionsPage busy={false} message="" version="" actions={null}
      connectedAliases={new Set()} onLocal={() => {}} report={() => {}}
      connect={async item => { opened.push(item.alias!); }}/>));
    await frame();
    await submit('invalid', 'connect');
    check(mount.querySelector('[role=alert]')?.textContent === '别名无效' && input('[name=alias]').value === 'invalid',
      'A failed save should keep the first-host form editable');
    await submit('dev', 'save');
    check(!opened.length && mount.querySelector('.host-card strong')?.textContent === 'dev',
      'Saving a host without connecting should update the host list');
    await click('.connect-title .primary');
    await submit('test', 'connect');
    check(opened.join() === 'test' && !mount.querySelector('dialog'), 'Only save-and-connect should open the new host');
    key('/');
    const search = input('.host-tools input');
    check(document.activeElement === search, 'Slash should focus host search');
    key('Enter');
    check(opened.length === 1, 'Ambiguous results should not connect');
    key('ArrowDown');
    key('ArrowRight');
    check(document.activeElement?.querySelector('strong')?.textContent === 'test', 'Arrows should move between host buttons');
    key('Escape');
    check(document.activeElement === search, 'Escape should return to search');

    const inputData = { alias: 'dev', connectionId: 'dev', host: 'example.org', port: 22, username: 'test', authMethod: 'auto' as const };
    flushSync(() => root.render(<WorkspaceStart server={{ input: inputData,
      info: { connectionId: 'dev', host: 'example.org', platform: 'linux', backend: 'tmux' }, status: '已连接' }}
      sessions={['one', 'two'].map(name => ({ name, attached: false, backend: 'tmux' }))}
      refreshing={false} busy={false} create={() => {}} open={name => opened.push(name)} retry={() => {}}/>));
    input('.session-launcher input').focus();
    key('Enter', true);
    key('ArrowDown');
    await frame();
    key('Enter');
    check(opened.join() === 'test,two', 'Session navigation must ignore IME commits and open the selected row');
    return ['First-host save, retry, save-only, host keyboard navigation and session selection'];
  } finally {
    root.unmount();
    mount.remove();
    Object.assign(desktop, { listSSHHosts, addSSHHost });
  }
}
