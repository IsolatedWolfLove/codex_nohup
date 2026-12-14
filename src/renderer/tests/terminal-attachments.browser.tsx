import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { TerminalAttachments } from '../src/TerminalAttachments';
import { openTerminalFiles } from '../src/terminal-attachments';
import { desktop } from '../src/desktop-api';

const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
function check(value: unknown, message: string) { if (!value) throw Error(message); }

export async function runAttachmentTests() {
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);
  const runtime = window.runtime, camera = window.nohopCamera;
  const original = {
    selectTerminalFiles: desktop.selectTerminalFiles, uploadTerminalFile: desktop.uploadTerminalFile,
    releaseTerminalFiles: desktop.releaseTerminalFiles, uploadCameraPhoto: desktop.uploadCameraPhoto, cancelDownload: desktop.cancelDownload };
  const captures: string[] = [], discarded: string[] = [], cancelled: string[] = [], inserted: string[] = [];
  const transfers: { terminal: string; photo: string; request: string; finish: (path: string) => void; fail: (error: Error) => void }[] = [];
  const events = new Map<string, (data: unknown) => void>();
  window.runtime = { EventsOn(name, callback) {
    events.set(name, callback);
    return () => { if (events.get(name) === callback) events.delete(name); };
  } };
  const albums: string[] = [];
  window.nohopCamera = { album: id => albums.push(id), capture: id => captures.push(id), discard: id => discarded.push(id) };
  desktop.cancelDownload = async id => { cancelled.push(id); };
  desktop.uploadCameraPhoto = (terminal, photo, request) =>
    new Promise((finish, fail) => transfers.push({ terminal, photo, request, finish, fail }));
  const render = (focused = true, terminalId = 'A:term', mobile = true, local = false, ready = true) => flushSync(() => root.render(<TerminalAttachments terminalId={terminalId}
    target="server A · Codex" focused={focused} disabled={false} local={local} mobile={mobile} ready={ready} insert={paths => inserted.push(...paths)}/>));
  const click = async (selector: string) => {
    document.querySelector<HTMLButtonElement>(selector)!.click();
    await frame();
  };
  const photo = document.createElement('canvas').toDataURL('image/jpeg').split(',')[1];
  const preview = (id?: string) => ({ id, size: 1024, width: 1600, height: 1200, preview: photo });
  const result = async (id = captures.at(-1)) => {
    events.get('nohop:photo')?.({ id, photos: [preview(id)] });
    await frame();
  };
  const dialog = '.photo-dialog[open]';
  const upload = dialog + ' footer .primary';
  try {
    render();
    await click('.camera-key');
    await result('stale');
    check(!document.querySelector(upload), 'Another camera result must not be accepted');
    await result();
    check(!transfers.length && document.querySelector(dialog)?.textContent?.includes('server A · Codex'),
      'Preview must name the target and wait for approval');
    await click(dialog + ' footer button:nth-child(2)');
    check(discarded[0] === captures[0] && captures.length === 2, 'Retake must release the previous photo');
    await result(captures[0]);
    check(!document.querySelector(upload), 'A late retake result must not restore the old photo');
    await result();
    await click(upload);
    check(transfers.length === 1 && transfers[0].photo === captures[1] && transfers[0].terminal === 'A:term',
      'Only the approved photo may reach the original terminal');
    events.get('download:progress')?.({ requestId: transfers[0].request, total: 1024, transferred: 512, stage: 'uploading' });
    await frame();
    check(document.querySelector(dialog + ' progress')?.getAttribute('value') === '50', 'Photo upload progress missing');
    transfers[0].fail(Error('SFTP unavailable'));
    await frame();
    check(!inserted.length && document.querySelector(dialog + ' [role=alert]')?.textContent === 'SFTP unavailable',
      'A failed upload must keep the photo for retry without inserting anything');
    await click(upload);
    check(transfers[1].photo === captures[1] && transfers[1].request !== transfers[0].request, 'Retry must use a fresh transfer ID');
    transfers[1].finish('/work/photo.jpg');
    await frame();
    check(inserted.join('') === '/work/photo.jpg' && discarded[1] === captures[1] && !document.querySelector(dialog),
      'A successful upload must insert once and discard the local photo');
    await click('.camera-key');
    events.get('nohop:photo')?.({ id: captures.at(-1), error: '' });
    await frame();
    check(!document.querySelector(dialog) && transfers.length === 2, 'Camera cancellation is a normal result');
    await click('.camera-key'); await result(); await click(upload);
    render(false);
    transfers[2].finish('/work/late.jpg');
    await frame();
    check(cancelled[0] === transfers[2].request && inserted.length === 1 && !document.querySelector(dialog),
      'Changing focus must cancel the transfer and ignore late success');
    render();
    await click('.camera-key');
    const pending = events.get('nohop:photo');
    events.get('terminal:event')?.({ type: 'disconnected', connectionId: 'A' });
    await frame();
    pending?.({ id: captures.at(-1), photos: [preview(captures.at(-1))] });
    await frame();
    check(!document.querySelector(dialog) && !events.size && captures.length === discarded.length,
      'Disconnect must release every native capture and event listener');
    await click('.camera-key'); await result(); await click(upload);
    await click(dialog + ' footer button:first-child');
    transfers[3].finish('/work/cancelled.jpg');
    await frame();
    check(cancelled[1] === transfers[3].request && inserted.length === 1 && !events.size,
      'Cancelling an upload must release progress and ignore a late response');
    await click('.camera-key'); await result();
    render(true, 'B:new');
    check(!document.querySelector(dialog) && captures.length === discarded.length && !events.size,
      'Changing terminal IDs must never retarget a pending photo');
    render();
    await click('[aria-label="从相册选择"]');
    events.get('nohop:photo')?.({ id: albums[0], photos: [preview('one'), preview('two'), preview('three')] });
    await frame();
    check(document.querySelectorAll(dialog + ' li img').length === 3, 'All album thumbnails must be visible');
    await click(dialog + ' li:nth-child(2) button');
    await click(upload);
    check(transfers[4].photo === 'one', 'Album uploads must preserve selection order');
    transfers[4].finish('/work/one.jpg');
    await frame();
    check(transfers[5].photo === 'three' && inserted.length === 1, 'Do not send removed or incomplete batches');
    transfers[5].fail(Error('retry item 3'));
    await frame();
    await click(upload);
    check(transfers[6].photo === 'three', 'Retry only the unfinished photos');
    transfers[6].finish('/work/three.jpg');
    await frame();
    check(inserted.slice(1).join() === '/work/one.jpg,/work/three.jpg' && discarded.at(-1) === albums[0],
      'Album must insert in order and release the whole native batch');
    window.nohopCamera = undefined;
    await click('.camera-key');
    check(document.querySelector(dialog + ' [role=alert]') && !document.querySelector(upload),
      'Missing native integration must display a recoverable error');
    await click(dialog + ' footer button:first-child');
    check(!events.size && transfers.length === 7, 'An unavailable camera cannot start a transfer or leak a listener');
    const releases: string[][] = [];
    desktop.releaseTerminalFiles = async ids => { releases.push(ids); };
    desktop.uploadTerminalFile = desktop.uploadCameraPhoto;
    const choices = [{ id: 'docA', name: '训练 记录.txt', size: 400 }, { id: 'docB', name: 'run.py', size: 52 }];
    desktop.selectTerminalFiles = async () => choices;
    await click('[aria-label="发文件给 AI"]');
    check(document.querySelector(dialog)?.textContent?.includes(choices[0].name) && transfers.length === 7,
      'The phone file button must review documents before uploading');
    await click(dialog + ' footer button:first-child');
    check(releases[0].join() === 'docA,docB', 'Closing the file picker must release the private copies');
    render(true, 'A:term', false);
    check(!document.querySelector('.camera-key') && !openTerminalFiles('B:other') && openTerminalFiles('A:term'),
      'Desktop action may open only in the target pane');
    await frame();
    await click(upload);
    check(transfers[7].terminal === 'A:term' && transfers[7].photo === 'docA', 'File uploads must use the selected token');
    transfers[7].finish('/files/a.txt'); await frame();
    transfers[8].finish('/files/b.py'); await frame();
    check(inserted.slice(-2).join() === '/files/a.txt,/files/b.py' && releases[1].join() === 'docA,docB',
      'Every selected file should be inserted in order and released');
    check(openTerminalFiles('A:term', ['/existing/data.csv']) && inserted.at(-1) === '/existing/data.csv' && transfers.length === 9,
      'SFTP paths already on this host need no re-upload');
    let lateSelection!: (files: typeof choices) => void;
    desktop.selectTerminalFiles = () => new Promise(resolve => { lateSelection = resolve; });
    openTerminalFiles('A:term'); await frame();
    render(false);
    lateSelection(choices); await frame();
    check(releases.at(-1)?.join() === 'docA,docB' && releases.length === 3 && !events.size && !document.querySelector(dialog),
      'Late file dialog results must be cleaned up after a focus change');
    desktop.selectTerminalFiles = async () => [];
    render(true, 'C:local', false, true);
    openTerminalFiles('C:local'); await frame();
    check(!document.querySelector(dialog) && !events.size, 'Native cancellation is silent');
    desktop.selectTerminalFiles = async () => [choices[0]];
    openTerminalFiles('C:local'); await frame();
    check(document.querySelector(upload)?.textContent === '插入路径', 'A local terminal uses the original path');
    await click(upload);
    transfers[9].finish('/local/path.txt'); await frame();
    check(inserted.at(-1) === '/local/path.txt' && !events.size, 'Local path was not inserted');
    render(true, 'A:cold', true, false, false);
    openTerminalFiles('A:cold', ['/existing/wait.png']); await frame();
    check(!inserted.includes('/existing/wait.png'), 'A new tab must wait for its terminal paste mode');
    render(false, 'A:cold'); await frame();
    check(!events.size && !inserted.includes('/existing/wait.png'), 'An unfocused destination must drop pending paths');
    render(true, 'A:cold', true, false, false);
    openTerminalFiles('A:cold', ['/existing/ready.png']); await frame();
    render(true, 'A:cold'); await frame();
    check(inserted.filter(p => p === '/existing/ready.png').length === 1 && !events.size, 'Paste once when ready');
    return ['Android camera preview, retake, cancellation, SFTP retry and original terminal identity',
      'Android camera ignores cancelled uploads, changed terminal IDs and unavailable native integration',
      'Album preview, removal, ordered batch and retry without duplicate uploads',
      'Desktop and Android document picker, original terminal, cancellation, existing SFTP and local paths',
      'Inactive SFTP target waits for input readiness and cancels on focus change'];
  } finally {
    root.unmount(); mount.remove();
    window.runtime = runtime; window.nohopCamera = camera;
    Object.assign(desktop, original);
  }
}
