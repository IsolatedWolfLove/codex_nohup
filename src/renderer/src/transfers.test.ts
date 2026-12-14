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
  it('finishes background downloads with no picker and serializes multiple file and folder tasks', async () => {
    const { queue, api, pending, progress } = fixture();
    const unmount = queue.subscribe(() => {});
    expect(queue.download(host, [...files, files[0]])).toBe(2);
    const [first, second] = queue.snapshot();
    expect(first.state).toBe('running');
    expect(second.state).toBe('queued');
    unmount();
    expect(api.cancelDownload).not.toHaveBeenCalled();
    progress({ requestId: 'unrelated', stage: 'uploading' });
    expect(queue.snapshot()[0].progress).toBeUndefined();
    progress({ requestId: first.id, stage: 'downloading', transferred: 5, total: 10 });
    expect(queue.snapshot()[0].progress?.transferred).toBe(5);
    expect(api.stageDownload).toHaveBeenCalledTimes(1);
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
