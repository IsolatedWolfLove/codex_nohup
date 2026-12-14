import { describe, expect, it, vi } from 'vitest';
import { homePath, invalidateDirectories, requestDirectory } from './directory-requests';
import { desktop } from './desktop-api';

vi.mock('./desktop-api', () => ({
  desktop: { listFilesTask: vi.fn(), cancelDownload: vi.fn(async () => {}), resolveHome: vi.fn(async () => '/home/user') },
}));

describe('directory reads', () => {
  it('shares pending reads, releases abandoned ones, and never reuses completed listings', async () => {
    const read = vi.mocked(desktop.listFilesTask);
    const directory = { path: '/test', parent: '/', entries: [] };
    read.mockResolvedValue(directory);
    const first = requestDirectory('s', '/test');
    const second = requestDirectory('s', '/test/');
    first.release(); first.release();
    expect(read).toHaveBeenCalledTimes(1);
    expect(desktop.cancelDownload).not.toHaveBeenCalled();
    expect(await second.result).toEqual(directory);
    second.release();
    const third = requestDirectory('s', '/test');
    third.release();
    expect(read).toHaveBeenCalledTimes(2);
    expect(desktop.cancelDownload).toHaveBeenCalledExactlyOnceWith(read.mock.calls[1][2]);
    await expect(third.result).rejects.toThrow('已取消');
  });

  it('invalidates stale replies and path-only lookups on reconnect', async () => {
    vi.mocked(desktop.listFilesTask).mockResolvedValue({ path: '/home', parent: '/', entries: [] });
    const home = homePath('stale');
    const other = homePath('other');
    const old = requestDirectory('stale', '/home');
    invalidateDirectories('stale');
    const fresh = requestDirectory('stale', '/home');
    await expect(home).rejects.toThrow('连接已更新');
    await expect(old.result).rejects.toThrow('已取消');
    await expect(fresh.result).resolves.toBeDefined();
    await expect(other).resolves.toEqual('/home/user');
    expect(homePath('other')).toBe(other);
    invalidateDirectories('other');
  });

  it('keeps drive roots distinct from paths relative to the drive working directory', async () => {
    const read = vi.mocked(desktop.listFilesTask).mockClear();
    read.mockResolvedValue({ path: 'C:/', parent: '', entries: [] });
    await Promise.all([requestDirectory('w', 'C:/').result, requestDirectory('w', 'C:').result]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
