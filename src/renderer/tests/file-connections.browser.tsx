import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { desktop } from '../src/desktop-api';
import { FileBrowser, type FileLocation } from '../src/FileBrowser';
import { TransferQueue } from '../src/transfers';

const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
export async function runFileConnectionTests() {
  const mount = document.body.appendChild(document.createElement('div'));
  const root = createRoot(mount);
  const { listFilesTask, deleteFile, saveTextFile, previewFile, cancelDownload } = desktop;
  const queue = new TransferQueue(desktop);
  const location: FileLocation = {
    info: { connectionId: 'cluster', instanceId: 'first', host: 'host-a', backend: 'tmux', platform: 'linux' },
    server: { id: 'cluster', name: 'cluster', scope: 'fixture', instanceId: 'first' }, path: '/tmp',
  };
  const render = (key: string, stale: boolean) => flushSync(() => root.render(<FileBrowser key={key}
    location={location} stale={stale} queue={queue} targets={[]} onAttach={() => {}} onBack={() => {}} showTransfers={() => {}}/>));
  const writes: string[] = [];
  const reads: string[] = [];
  try {
    desktop.cancelDownload = async () => {};
    desktop.listFilesTask = async id => {
      reads.push(id);
      return { path: '/tmp', parent: '/', entries: [{ path: '/tmp/result.txt', name: 'result.txt', isDir: false, modified: 0, size: 3 }] };
    };
    desktop.previewFile = async id => {
      reads.push(id);
      return { name: 'result.txt', kind: 'text', data: 'old', version: 'version', truncated: false, mime: 'text/plain' };
    };
    desktop.deleteFile = async id => { writes.push(id); };
    desktop.saveTextFile = async id => { writes.push(id); return 'saved'; };
    render('delete', false); await frame();
    mount.querySelector<HTMLButtonElement>('[aria-label="删除 result.txt"]')!.click(); await frame();
    if (!mount.querySelector('dialog[open]')) throw Error('Missing delete confirmation');
    render('delete', true); await frame();
    if (mount.querySelector('dialog, .files-row') || !mount.textContent?.includes('原 SSH 连接已失效')) throw Error('Old delete still available');
    render('edit', false); await frame();
    mount.querySelector<HTMLButtonElement>('.files-name')!.click(); await frame();
    mount.querySelector<HTMLButtonElement>('.preview-actions button')!.click(); await frame();
    const draft = mount.querySelector<HTMLTextAreaElement>('.text-editor')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, 'my draft');
    draft.dispatchEvent(new Event('input', { bubbles: true })); await frame();
    const save = mount.querySelector<HTMLButtonElement>('.preview-actions .primary')!;
    if (save.disabled) throw Error('Edited draft not ready');
    render('edit', true); await frame();
    save.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, code: 'KeyS' }));
    if (!draft.isConnected || !draft.readOnly || draft.value !== 'my draft' || !save.disabled || writes.length ||
        !reads.length || reads.some(id => id !== 'cluster:first')) throw Error('Stale SFTP draft escaped its login');
  } finally {
    root.unmount(); mount.remove();
    Object.assign(desktop, { listFilesTask, deleteFile, saveTextFile, previewFile, cancelDownload });
  }
}
