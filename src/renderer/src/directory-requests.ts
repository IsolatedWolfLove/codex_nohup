import type { RemoteDirectory } from '../../shared/contracts';
import { desktop } from './desktop-api';

interface Pending {
  connectionId: string;
  requestId: string;
  readers: number;
  result: Promise<RemoteDirectory>;
}

const pending = new Map<string, Pending>();
const homes = new Map<string, Promise<string>>();

export function homePath(connectionId: string): Promise<string> {
  const existing = homes.get(connectionId);
  if (existing) return existing;
  const result = desktop.resolveHome(connectionId).then(path => {
    if (homes.get(connectionId) !== result) throw new Error('连接已更新');
    return path;
  }).catch(error => {
    if (homes.get(connectionId) === result) homes.delete(connectionId);
    throw error;
  });
  homes.set(connectionId, result);
  return result;
}

function cancel(key: string, item: Pending) {
  if (pending.get(key) !== item) return;
  pending.delete(key);
  void desktop.cancelDownload(item.requestId).catch(() => undefined);
}

export function invalidateDirectories(connectionId: string) {
  const matches = (id: string) => id === connectionId || id.startsWith(connectionId + ':');
  for (const id of homes.keys()) if (matches(id)) homes.delete(id);
  for (const [key, item] of pending) if (matches(item.connectionId)) cancel(key, item);
}

// Only share in-flight reads. Explicit refreshes must see subsequent changes.
// A completion popup closing must not cancel a file page's identical request.
export function requestDirectory(connectionId: string, path: string) {
  const normalized = /^[a-z]:\/$/i.test(path) ? path : (path || '.').replace(/([^/])\/$/, '$1');
  const key = JSON.stringify([connectionId, normalized]);
  let item = pending.get(key);
  if (!item) {
    const requestId = crypto.randomUUID();
    const result = desktop.listFilesTask(connectionId, path, requestId).then(directory => {
      if (pending.get(key)?.requestId !== requestId) throw new Error('目录请求已取消');
      if (normalized === '.' && !homes.has(connectionId)) homes.set(connectionId, Promise.resolve(directory.path));
      return directory;
    }).finally(() => {
      if (pending.get(key)?.requestId === requestId) pending.delete(key);
    });
    item = { connectionId, requestId, result, readers: 0 };
    pending.set(key, item);
  }
  item.readers++;
  let released = false;
  return { result: item.result, release: () => {
    if (released) return;
    released = true;
    if (--item.readers === 0) cancel(key, item);
  } };
}
