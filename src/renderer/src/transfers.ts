import { connectionHandle } from './connection-handle';
import type { DownloadProgress } from '../../shared/contracts';
import type { DesktopApi } from '../../shared/desktop-api';
import { readDownloadTask, saveDownloadTask } from './file-preview';

export type TransferMode = Parameters<DesktopApi['setTransferMode']>[1];
export const maxTransfers = 16;
export function transferLimit(mode: TransferMode) {
  if (mode === 'interactive') return 1;
  if (mode === 'throughput') return 8;
  const n = Number(mode.slice(7));
  return mode.startsWith('custom:') && Number.isInteger(n) && n >= 1 && n <= maxTransfers ? n : 4;
}

export interface TransferServer { id: string; name: string; scope: string; instanceId?: string; identity?: string }
export const transferHandle = (server: TransferServer) => connectionHandle(server.id, server.instanceId);
export function sameServer(a: TransferServer, b: TransferServer) {
  return a.scope === b.scope && (!b.identity || a.identity === b.identity);
}
function sameLogin(a: TransferServer, b: TransferServer) {
  return sameServer(a, b) && transferHandle(a) === transferHandle(b);
}
export type TransferKind = 'upload' | 'download' | 'folder';
export type TransferState = 'queued' | 'running' | 'cancelling' | 'paused' | 'failed' | 'ready' | 'saving' | 'discarding' | 'done';
export interface Transfer {
  id: string;
  server: TransferServer;
  path: string;
  kind: TransferKind;
  state: TransferState;
  staged?: boolean;
  progress?: DownloadProgress;
  error?: string;
  destination?: string;
}

type Bridge = Pick<DesktopApi, 'stageDownload' | 'saveDownload' | 'selectUploads' | 'resumeUpload' | 'cancelDownload' |
  'forgetDownload' | 'forgetUpload' | 'onDownloadProgress'>;
const storageKey = 'nohop.transfers.v1';
// The durable snapshot changes on membership/server changes. Staging a
// download only needs one bit; avoid serializing an entire large selection.
const readyKey = (id: string) => storageKey + '.ready.' + id;
const uploadDirectory = (task: Transfer) => JSON.stringify([task.server.id, task.path.slice(0, task.path.lastIndexOf('/'))]);
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export const inProgress = (task: Transfer) => ['running', 'saving', 'cancelling'].includes(task.state);
export const transferName = (task: Transfer) => (task.path.split('/').pop() || task.path) + (task.kind === 'folder' ? '.zip' : '');

function restore(raw: string | null): Transfer[] {
  const saved = JSON.parse(raw ?? '[]');
  const tasks: Transfer[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(saved)) return tasks;
  for (const record of saved) {
    if (!record || typeof record.id !== 'string' || !record.id || seen.has(record.id) || typeof record.path !== 'string' ||
        !['download', 'folder', 'upload'].includes(record.kind) || typeof record.server?.id !== 'string' ||
        typeof record.server?.name !== 'string' || typeof record.server?.scope !== 'string') continue;
    const { id, path, kind, server } = record;
    const staged = kind !== 'upload' && (record.staged === true || localStorage.getItem(readyKey(id)) === '1');
    // No automatic replays of file writes from localStorage on app launch.
    tasks.push({ id, path, kind, server, staged, state: staged ? 'ready' : 'paused' });
    seen.add(id);
  }
  return tasks;
}

// The workspace owns one queue. Pages subscribe to snapshots and never own
// transfer lifetimes. Network tasks can overlap, native file pickers cannot.
export class TransferQueue {
  private items: Transfer[] = [];
  private listeners = new Set<() => void>();
  private servers: TransferServer[] = [];
  private migrated = new Set<string>();
  private running = new Map<string, Transfer>();
  private limits = new Map<string, number>();
  private uploaded = new Map<string, Transfer>();
  private saving = '';
  private picking = false;
  private loaded = false;
  warning = '';
  onReady?: (task: Transfer) => void;
  onUploaded?: (task: Transfer) => void;

  constructor(private api: Bridge) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  snapshot = () => this.items;
  warn(text: string) {
    this.warning = text;
    this.items = [...this.items];
    this.publish();
  }
  connect() {
    if (!this.loaded) {
      this.loaded = true;
      try { this.items = restore(localStorage.getItem(storageKey)); }
      catch { this.warning = '无法读取传输记录'; }
      this.publish();
    }
    return this.api.onDownloadProgress(progress => {
      if (!this.running.has(progress.requestId) && progress.requestId !== this.saving) return;
      const task = this.find(progress.requestId);
      if (task && inProgress(task)) this.update(task.id, { progress: { ...task.progress, ...progress } });
    });
  }
  onlineServers() { return this.servers; }
  setServers(servers: TransferServer[]) {
    this.servers = servers;
    for (const id of this.running.keys()) {
      const task = this.find(id);
      if (task && !this.online(task)) void this.pause(id);
    }
    for (const server of servers) {
      if (this.migrated.has(server.id)) continue;
      this.migrated.add(server.id);
      const legacy = readDownloadTask(server.id);
      if (!legacy) continue;
      if (!this.find(legacy.id)) {
        this.items = [...this.items, { id: legacy.id, path: legacy.path, kind: legacy.folder ? 'folder' : 'download', server, state: 'paused' }];
      }
      try { this.persist(); saveDownloadTask(server.id, null); }
      catch { this.warning = '无法迁移旧下载记录'; }
    }
    this.items = this.items.map(task => {
      if (task.state !== 'queued' || this.online(task)) return task;
      return { ...task, state: 'paused', error: '连接已断开' };
    });
    this.publish();
    this.pump();
  }
  private find(id: string) { return this.items.find(task => task.id === id); }
  private connected(task: Transfer) {
    return this.servers.find(s => sameLogin(s, task.server));
  }
  // A manually reconnected host gets a new connection ID. Only allow explicit
  // retries with an unambiguous match. Go verifies the actual server as well.
  private match(task: Transfer) {
    const exact = this.connected(task);
    if (exact) return exact;
    const matches = this.servers.filter(s => sameServer(s, task.server));
    return matches.length === 1 ? matches[0] : undefined;
  }
  online(task: Transfer) { return !!this.connected(task); }
  canRetry(task: Transfer) { return !!this.match(task); }
  private persist() {
    const tasks = this.items.filter(t => t.state !== 'done').map(({ id, server: { instanceId: _, ...server }, path, kind, staged }) => ({ id, server, path, kind, staged }));
    if (tasks.length) localStorage.setItem(storageKey, JSON.stringify(tasks));
    else localStorage.removeItem(storageKey);
  }
  private publish(save = false) {
    if (save) {
      try { this.persist(); this.warning = ''; }
      catch { this.warning = '无法保存最新传输记录，请检查本机存储空间'; }
    }
    for (const listener of this.listeners) listener();
    // A batch can take minutes. Refresh the directory once the last upload
    // finishes, even if the last item was cancelled, removed or failed.
    for (const [key, task] of this.uploaded) {
      if (this.items.some(t => t.kind === 'upload' && (t.state === 'queued' || inProgress(t)) && uploadDirectory(t) === key)) continue;
      this.uploaded.delete(key);
      this.onUploaded?.(task);
    }
  }
  private update(id: string, patch: Partial<Transfer>) {
    const before = this.find(id);
    if (!before) return;
    const next = { ...before, ...patch };
    this.items = this.items.map(t => t.id === id ? next : t);
    if (next.state === 'done' || next.server.id !== before.server.id || (before.staged && !next.staged)) {
      this.publish(true);
      if (before.staged && !next.staged) this.clearReady(id);
      return;
    }
    if (next.staged && !before.staged) {
      try { localStorage.setItem(readyKey(id), '1'); }
      catch { this.publish(true); return; } // Fall back to the existing snapshot.
    }
    this.publish();
  }
  private clearReady(id: string) {
    try { localStorage.removeItem(readyKey(id)); }
    catch { this.warning = '无法移除传输缓存标记'; }
  }
  private enqueue(batch: Transfer[]) {
    if (!batch.length) return;
    const before = this.items;
    this.items = [...before, ...batch];
    try { this.persist(); }
    catch { this.items = before; throw new Error('无法保存传输记录，请检查本机存储空间'); }
    this.publish();
    this.pump();
  }
  download(server: TransferServer, files: { path: string; isDir: boolean }[]) {
    const batch: Transfer[] = [];
    const pending = new Set(this.items.filter(t => t.state !== 'done' && t.server.id === server.id && sameServer(server, t.server))
      .map(t => t.kind + ':' + t.path));
    if (!this.servers.some(s => sameLogin(s, server))) throw new Error('服务器已断开，请重新连接后下载');
    for (const file of files) {
      const kind = file.isDir ? 'folder' : 'download';
      const key = kind + ':' + file.path;
      if (!file.path || pending.has(key)) continue;
      pending.add(key);
      batch.push({ server, id: crypto.randomUUID(), kind, path: file.path, state: 'queued' });
    }
    if (!batch.length) throw new Error('文件已在传输中心，请查看或继续原任务');
    this.enqueue(batch);
    return batch.length;
  }
  async upload(server: TransferServer, dir: string) {
    if (!this.servers.some(s => sameLogin(s, server))) throw new Error('服务器已断开，请重新打开文件管理');
    if (this.picking || this.saving) throw new Error('请先完成当前文件选择');
    this.picking = true;
    try {
      const files = await this.api.selectUploads(transferHandle(server), dir);
      const batch: Transfer[] = files.map(file => ({
        id: file.id, server, kind: 'upload', path: dir.replace(/\/$/, '') + '/' + file.name,
        state: this.servers.some(s => sameLogin(s, server)) ? 'queued' : 'paused',
      }));
      try { this.enqueue(batch); }
      catch (err) {
        await Promise.allSettled(batch.map(t => this.api.forgetUpload(server.id, t.id, false)));
        throw err;
      }
      return files.length;
    } finally { this.picking = false; }
  }
  setMode(server: TransferServer, mode: TransferMode) {
    this.limits.set(server.scope, transferLimit(mode));
    this.pump();
  }
  private pump() {
    while (this.running.size < maxTransfers) {
      const busy = [...this.running.values()];
      const counts = new Map<string, number>();
      for (const { server } of busy) counts.set(server.scope, (counts.get(server.scope) ?? 0) + 1);
      // Prefer the least busy host, preserving queue order for ties. Never
      // race an upload against another operation on its destination.
      let task: Transfer | undefined, lowest = Infinity;
      for (const next of this.items) {
        if (next.state !== 'queued' || !this.online(next)) continue;
        const scope = next.server.scope;
        const count = counts.get(scope) ?? 0;
        if (count >= lowest || count >= (this.limits.get(scope) ?? transferLimit('auto'))) continue;
        if (busy.some(t => t.server.scope === scope && t.path === next.path)) continue;
        task = next;
        lowest = count;
        if (!count) break;
      }
      if (!task) return;
      this.running.set(task.id, task);
      this.update(task.id, { state: 'running', error: undefined, progress: undefined });
      void this.run(task);
    }
  }
  private async run(task: Transfer) {
    const { id, server, kind, path } = task;
    try {
      if (kind === 'upload') {
        const destination = await this.api.resumeUpload(transferHandle(server), id);
        this.uploaded.set(uploadDirectory(task), task);
        this.update(id, { state: 'done', destination });
      } else {
        await this.api.stageDownload(transferHandle(server), path, id, kind === 'folder');
        const cancelled = this.find(id)?.state === 'cancelling';
        this.update(id, { state: 'ready', staged: true, progress: undefined });
        // A batch can finish in any order. Do not pop up a picker for an arbitrary last file.
        if (!cancelled && this.running.size === 1 && !this.items.some(t => t.state === 'queued' ||
          (t.id !== id && t.state === 'ready'))) this.onReady?.(this.find(id)!);
      }
    } catch (error) {
      const paused = this.find(id)?.state === 'cancelling';
      this.update(id, { state: paused ? 'paused' : 'failed', error: paused ? undefined : message(error) });
    } finally {
      this.running.delete(id);
      this.pump();
    }
  }
  async save(id: string) {
    const task = this.find(id);
    if (task?.state !== 'ready' || this.saving || this.picking) return;
    this.saving = id;
    this.update(id, { state: 'saving', error: undefined, progress: { requestId: id, stage: 'choosing' } });
    try {
      const destination = await this.api.saveDownload(id);
      if (!destination) {
        this.update(id, { state: 'ready', progress: undefined });
        return;
      }
      // Keep a visible cleanup action if local cache removal failed.
      try {
        await this.api.forgetDownload(id);
        this.update(id, { state: 'done', destination, staged: false, progress: undefined });
      } catch (error) {
        this.update(id, { state: 'ready', destination, error: '已保存，缓存清理失败 · ' + message(error) });
      }
    } catch (error) {
      const reason = message(error);
      // A missing staged file needs a new transfer. Picker cancellation or
      // a failed destination write should keep the local copy available.
      if (/未找到下载记录|缓存已失效|本地缓存不完整/.test(reason)) {
        this.update(id, { state: 'failed', staged: false, error: reason, progress: undefined });
      } else {
        this.update(id, { state: 'ready', error: this.find(id)?.state === 'cancelling' ? undefined : reason, progress: undefined });
      }
    } finally { this.saving = ''; }
  }
  retry(id: string) {
    const task = this.find(id);
    if (!task || !['paused', 'failed'].includes(task.state)) return;
    const server = this.match(task);
    if (!server) return;
    this.update(id, { state: 'queued', server, error: undefined, progress: undefined });
    this.pump();
  }
  async pause(id: string) {
    const task = this.find(id);
    if (!task) return;
    if (task.state === 'queued') { this.update(id, { state: 'paused' }); return; }
    if (task.state !== 'running' && task.state !== 'saving') return;
    this.update(id, { state: 'cancelling' });
    try { await this.api.cancelDownload(id); }
    catch (error) {
      if (this.find(id)?.state === 'cancelling') this.update(id, { state: task.state, error: message(error) });
    }
  }
  async discard(id: string, removePartial = true) {
    const task = this.find(id);
    if (!task || inProgress(task) || task.state === 'discarding') return;
    this.update(id, { state: 'discarding' });
    try {
      if (task.state !== 'done') {
        if (task.kind === 'upload') await this.api.forgetUpload(transferHandle(this.match(task) ?? task.server), id, removePartial);
        else await this.api.forgetDownload(id);
      }
      this.items = this.items.filter(t => t.id !== id);
      if (task.staged) this.clearReady(id);
      this.publish(true);
    } catch (error) { this.update(id, { state: task.state === 'queued' ? 'paused' : task.state, error: message(error) }); }
    this.pump();
  }
  clearDone() {
    this.items = this.items.filter(task => task.state !== 'done');
    this.publish();
  }
}
