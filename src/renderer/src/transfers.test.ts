import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadProgress } from '../../shared/contracts';
import { TransferQueue } from './transfers';

const host = { id: 'ssh', scope: 'user@server', name: 'server' };
const files = [{ path: '/work/report.pdf', isDir: false }, { path: '/work/output', isDir: true }];
let storage: Map<string, string>;

function fixture() {
  let progress: (p: DownloadProgress) => void = () => {};
  const pending: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  const api = {
    onDownloadProgress: (callback: typeof progress) => { progress = callback; return () => {}; },
    stageDownload: vi.fn(() => new Promise<void>((resolve, reject) => pending.push({ resolve, reject }))),
    saveDownload: vi.fn().mockResolvedValue('file.pdf'),
    forgetDownload: vi.fn().mockResolvedValue(undefined),
    cancelDownload: vi.fn().mockResolvedValue(undefined),
    selectUploads: vi.fn().mockResolvedValue([{ id: 'native-1', name: 'A', size: 10 }, { id: 'native-2', name: 'B', size: 20 }]),
    resumeUpload: vi.fn().mockResolvedValue('/work/done'),
    forgetUpload: vi.fn().mockResolvedValue(undefined),
  };
  const queue = new TransferQueue(api);
  queue.connect();
  queue.setServers([host]);
  return { queue, api, pending, progress };
}
beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('workspace transfers', () => {
  it('runs file and folder downloads together and restores both without opening a picker', async () => {
    const { queue, api, pending, progress } = fixture();
    const unmount = queue.subscribe(() => {});
    expect(queue.download(host, [...files, files[0]])).toBe(2);
    const [first, second] = queue.snapshot();
    expect(first.state).toBe('running');
    expect(second.state).toBe('running');
    unmount();
    expect(api.cancelDownload).not.toHaveBeenCalled();
    progress({ requestId: 'unrelated', stage: 'uploading' });
    expect(queue.snapshot()[0].progress).toBeUndefined();
    progress({ requestId: first.id, stage: 'downloading', transferred: 5, total: 10 });
    expect(queue.snapshot()[0].progress?.transferred).toBe(5);
    expect(api.stageDownload).toHaveBeenCalledTimes(2);
    pending[0].resolve();
    await Promise.resolve();
    expect(queue.snapshot()[0].state).toBe('ready');
    expect(api.stageDownload).toHaveBeenLastCalledWith(host.id, second.path, second.id, true);
    pending[1].resolve();
    await Promise.resolve();
    expect(api.saveDownload).not.toHaveBeenCalled();
    const restart = fixture();
    restart.queue.setServers([]);
    expect(restart.queue.snapshot().map(t => t.state)).toEqual(['ready', 'ready']);
    restart.api.saveDownload.mockResolvedValueOnce('');
    await restart.queue.save(first.id);
    expect(restart.queue.snapshot()[0].state).toBe('ready');
    expect(restart.api.forgetDownload).not.toHaveBeenCalled();
    await restart.queue.save(first.id);
    expect(restart.api.forgetDownload).toHaveBeenCalledWith(first.id);
    expect(restart.api.stageDownload).not.toHaveBeenCalled();
    restart.queue.clearDone();
    expect(restart.queue.snapshot()).toHaveLength(1);
    await restart.queue.discard(second.id);
    expect(storage.size).toBe(0);
  });
  it('pauses running and pending work, retains IDs and refuses a different account on retry', async () => {
    const { queue, api, pending } = fixture();
    queue.setMode(host, 'interactive');
    queue.download(host, files);
    const [first, second] = queue.snapshot();
    await queue.pause(second.id);
    await queue.pause(first.id);
    expect(api.cancelDownload).toHaveBeenCalledExactlyOnceWith(first.id);
    pending[0].reject(Error('cancelled'));
    await Promise.resolve();
    expect(queue.snapshot().map(t => t.state)).toEqual(['paused', 'paused']);
    const restart = fixture();
    restart.queue.setServers([{ ...host, scope: 'other' }]);
    restart.queue.retry(first.id);
    expect(restart.api.stageDownload).not.toHaveBeenCalled();
    restart.queue.setServers([{ ...host, id: 'new' }]);
    restart.queue.retry(first.id);
    expect(restart.api.stageDownload).toHaveBeenCalledWith('new', first.path, first.id, false);
    restart.pending[0].reject(Error('changed'));
    await Promise.resolve();
    expect(restart.queue.snapshot()[0].error).toBe('changed');
  });
  it('enqueues native picker results and can discard interrupted upload state', async () => {
    const { api, queue } = fixture();
    api.resumeUpload.mockRejectedValueOnce(Error('interrupted'));
    expect(await queue.upload(host, '/work')).toBe(2);
    await vi.waitFor(() => expect(queue.snapshot()[1].state).toBe('done'));
    expect(api.resumeUpload).toHaveBeenNthCalledWith(2, host.id, 'native-2');
    expect(queue.snapshot()[0].path).toBe('/work/A');
    expect(queue.snapshot()[0].state).toBe('failed');
    expect(storage.get('nohop.transfers.v1')).not.toContain('native-2');
    await queue.discard('native-1');
    expect(api.forgetUpload).toHaveBeenCalledExactlyOnceWith('ssh', 'native-1', true);
    expect(storage.size).toBe(0);
  });
  it('refreshes a directory once when the last upload fails after a successful file', async () => {
    const { queue, api } = fixture();
    const uploaded = vi.fn();
    queue.onUploaded = uploaded;
    let reject!: (reason: Error) => void;
    api.resumeUpload.mockResolvedValueOnce('/work/A').mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    await queue.upload(host, '/work');
    await vi.waitFor(() => expect(queue.snapshot()[1].state).toBe('running'));
    expect(uploaded).not.toHaveBeenCalled();
    reject(Error('write failed'));
    await vi.waitFor(() => expect(uploaded).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: '/work/A' })));
  });
  it('keeps a failed export ready but lets the user re-download a missing cache', async () => {
    const { queue, api, pending } = fixture();
    queue.download(host, [files[0]]);
    const [task] = queue.snapshot();
    pending[0].resolve();
    await Promise.resolve();
    api.saveDownload.mockRejectedValueOnce(Error('磁盘已满')).mockRejectedValueOnce(Error('本地缓存不完整，请重新下载'));
    await queue.save(task.id);
    expect(queue.snapshot()[0]).toMatchObject({ state: 'ready', staged: true });
    await queue.save(task.id);
    expect(queue.snapshot()[0]).toMatchObject({ state: 'failed', staged: false });
    expect(fixture().queue.snapshot()[0]).toMatchObject({ state: 'paused', staged: false });
    expect(api.stageDownload).toHaveBeenCalledTimes(1);
    queue.retry(task.id);
    expect(api.stageDownload).toHaveBeenCalledTimes(2);
    expect(api.stageDownload).toHaveBeenLastCalledWith(host.id, task.path, task.id, false);
  });
  it('imports the old single transfer record only once, without auto-restarting', () => {
    storage.set('nohop.download.ssh', JSON.stringify({ id: 'original', folder: false, path: '/old' }));
    const { queue, api } = fixture();
    queue.setServers([host]);
    expect(storage.has('nohop.download.ssh')).toBe(false);
    expect(api.stageDownload).not.toHaveBeenCalled();
    expect(queue.snapshot()).toMatchObject([{ state: 'paused', id: 'original', path: '/old', kind: 'download' }]);
    expect(fixture().queue.snapshot()).toHaveLength(1);
  });
  it('rolls back new jobs when local storage cannot persist them', async () => {
    const { queue, api } = fixture();
    vi.stubGlobal('localStorage', { setItem: () => { throw Error('full'); } });
    expect(() => queue.download(host, files)).toThrow('无法保存');
    expect(api.stageDownload).not.toHaveBeenCalled();
    await expect(queue.upload(host, '/work')).rejects.toThrow('无法保存');
    expect(api.forgetUpload).toHaveBeenCalledTimes(2);
    expect(queue.snapshot()).toEqual([]);
  });
});

describe('multi-server transfer scheduling', () => {
  const other = { ...host, id: 'b', scope: 'b@example.net' };
  const third = { ...host, id: 'c', scope: 'c@example.net' };
  it('starts a second click immediately, routes independent progress and handles out-of-order completion', async () => {
    const { queue, api, pending, progress } = fixture();
    queue.onReady = vi.fn();
    queue.download(host, [files[0]]);
    queue.download(host, [{ path: '/second', isDir: false }]);
    const [a, b] = queue.snapshot();
    expect(api.stageDownload).toHaveBeenCalledTimes(2);
    expect(() => queue.download(host, [files[0]])).toThrow('已在传输中心');
    progress({ requestId: b.id, stage: 'downloading', transferred: 7 });
    expect(queue.snapshot()[1].progress?.transferred).toBe(7);
    expect(queue.snapshot()[0].progress).toBeUndefined();
    pending[1].resolve(); await Promise.resolve();
    expect(queue.snapshot().map(t => t.state)).toEqual(['running', 'ready']);
    pending[0].resolve(); await Promise.resolve();
    expect(queue.snapshot()[0]).toMatchObject({ id: a.id, state: 'ready' });
    expect(queue.onReady).not.toHaveBeenCalled();
  });

  it('bounds per-account work, changes limits live and fills a freed slot after a pause', async () => {
    const { queue, api, pending } = fixture();
    const alias = { ...host, id: 'another-alias' };
    queue.setServers([host, alias, other, third]);
    queue.download(host, Array.from({ length: 6 }, (_, i) => ({ path: '/' + i, isDir: false })));
    queue.download(alias, [files[0]]);
    queue.download(other, [files[0]]);
    queue.download(third, [files[0]]);
    expect(queue.snapshot().map(t => t.state)).toEqual(['running','running','running','running','queued','queued','queued','running','running']);
    const [a, b] = queue.snapshot();
    await queue.pause(a.id);
    pending[0].reject(Error('cancelled')); await Promise.resolve();
    expect(queue.snapshot()[0].state).toBe('paused');
    expect(queue.snapshot()[1]).toMatchObject({ id: b.id, state: 'running' });
    expect(queue.snapshot()[4].state).toBe('running');
    queue.setMode(host, 'custom:5');
    expect(queue.snapshot()[5].state).toBe('running');
    queue.setMode(host, 'interactive');
    pending[1].resolve(); await Promise.resolve();
    expect(queue.snapshot()[6].state).toBe('queued');
    queue.setMode(host, 'throughput');
    expect(queue.snapshot()[6].state).toBe('running');
    expect(api.cancelDownload).toHaveBeenCalledExactlyOnceWith(a.id);
  });

  it('shares the global bound across hosts and avoids concurrent writes to the same destination', async () => {
    const { queue, pending, api } = fixture();
    queue.setServers([host, other]);
    queue.setMode(host, 'custom:16');
    queue.download(host, Array.from({ length: 17 }, (_, i) => ({ path: '/' + i, isDir: false })));
    queue.download(other, [files[0]]);
    expect(pending).toHaveLength(16);
    pending[0].resolve(); await Promise.resolve();
    expect(api.stageDownload).toHaveBeenLastCalledWith(other.id, files[0].path, expect.any(String), false);
    api.selectUploads.mockResolvedValue([{ id: 'A', name: 'report.pdf', size: 1 }]);
    await queue.upload(other, '/work');
    pending[1].resolve(); await Promise.resolve();
    expect(api.resumeUpload).not.toHaveBeenCalled();
    pending[16].resolve(); await Promise.resolve();
    expect(api.resumeUpload).toHaveBeenCalledWith(other.id, 'A');
  });

  it('persists one snapshot plus tiny completion markers and recovers offline', async () => {
    const { queue, api } = fixture();
    let bytes = 0, writes = 0;
    const original = localStorage.setItem;
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      writes++;
      bytes += value.length;
      original(key, value);
    });
    api.stageDownload.mockResolvedValue(undefined);
    const n = 1000;
    queue.download(host, Array.from({ length: n }, (_, i) => ({ path: '/item-' + i, isDir: false })));
    await vi.waitFor(() => expect(queue.snapshot().at(-1)?.state).toBe('ready'));
    expect(writes).toBe(n + 1);
    expect(bytes).toBeLessThan(300_000);
    const restart = fixture();
    expect(restart.api.stageDownload).not.toHaveBeenCalled();
    expect(restart.queue.snapshot().filter(item => item.state === 'ready')).toHaveLength(n);
  });

  it('keeps an offline peer paused and never opens two native pickers', async () => {
    const { queue, api, pending } = fixture();
    queue.setServers([host, other]);
    queue.setMode(host, 'interactive');
    queue.download(host, files);
    queue.download(other, [files[0]]);
    const [a, , b] = queue.snapshot();
    queue.setServers([other]);
    expect(api.cancelDownload).toHaveBeenCalledExactlyOnceWith(a.id);
    pending[0].reject(Error('disconnect'));
    pending[1].resolve();
    await Promise.resolve();
    expect(queue.snapshot().map(t => t.state)).toEqual(['paused', 'paused', 'ready']);
    let finish!: (name: string) => void;
    api.saveDownload.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const saving = queue.save(b.id);
    await expect(queue.upload(other, '/work')).rejects.toThrow('文件选择');
    finish('');
    await saving;
    expect(queue.snapshot()[2].state).toBe('ready');
  });
});

it('pins transfers to one login and requires the original destination for retries', async () => {
  const { queue, api, pending } = fixture();
  const first = { ...host, instanceId: 'first', identity: 'verified-a' };
  const second = { ...host, instanceId: 'second', identity: 'verified-b' };
  queue.setServers([first]);
  queue.download(first, [files[0]]);
  const [task] = queue.snapshot();
  expect(api.stageDownload).toHaveBeenCalledWith('ssh:first', files[0].path, task.id, false);
  queue.setServers([second]);
  pending[0].reject(Error('disconnected'));
  await Promise.resolve();
  expect(queue.canRetry(task)).toBe(false);
  expect(() => queue.download(first, files)).toThrow('断开');
  await expect(queue.upload(first, '/tmp')).rejects.toThrow('断开');
  expect(api.selectUploads).not.toHaveBeenCalled();
  queue.setServers([{ ...first, instanceId: 'third' }]);
  queue.retry(task.id);
  expect(api.stageDownload).toHaveBeenLastCalledWith('ssh:third', files[0].path, task.id, false);
});
