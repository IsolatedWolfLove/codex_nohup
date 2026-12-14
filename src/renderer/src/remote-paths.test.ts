import { afterEach, describe, expect, it, vi } from 'vitest';
import { desktop } from './desktop-api';
import { canPreview } from './file-preview';
import { absoluteRemote, joinRemote, parentRemote, readShortcuts, selectedPath, terminalPath, updateShortcuts, workingDirectory } from './remote-paths';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('terminal and SFTP paths', () => {
  it('reads the active tmux directory and falls back without writing into the running program', async () => {
    const current = vi.spyOn(desktop, 'terminalDirectory').mockResolvedValueOnce('/work/live').mockRejectedValueOnce(Error('closed'));
    const tab = { key: 's1', id: 't1', backend: 'tmux', connectionId: 'server', cwd: '/work/initial', name: 'test' };
    expect(await workingDirectory(tab)).toBe('/work/live');
    expect(await workingDirectory(tab)).toBe('/work/initial');
    expect(await workingDirectory({ ...tab, backend: 'screen' })).toBe('/work/initial');
    expect(await workingDirectory()).toBe('');
    expect(current).toHaveBeenCalledTimes(2);
  });

  it('resolves absolute, drive-root, home and relative paths without changing .. or spaces', () => {
    expect(absoluteRemote('C:\\Users\\name')).toBe(true);
    expect(joinRemote('../a b.py', '/src/', '/home')).toBe('/src/../a b.py');
    expect(joinRemote('~/model', '/src', '/home/me/')).toBe('/home/me/model');
    expect(joinRemote('~', '/src', 'C:\\')).toBe('C:/');
    expect(joinRemote('', '/src', '/home')).toBe('/home');
    expect(joinRemote('/absolute', '/src', '/home')).toBe('/absolute');
    expect(joinRemote('from-home', '', '/home')).toBe('/home/from-home');
    expect(parentRemote('/root.yaml')).toBe('/');
    expect(parentRemote('C:/config.ini')).toBe('C:/');
    expect(parentRemote('/C:/config.ini')).toBe('/C:/');
    expect(parentRemote('D:\\dir\\src.txt')).toBe('D:/dir');
  });

  it('extracts the path under the pointer, optional editor line numbers and explicit selections', () => {
    const text = 'log output\nSee "src/训练 数据.py" or ./config.yaml:12:7, then retry';
    expect(terminalPath(text, text.indexOf('数据'), '')).toBe('src/训练 数据.py');
    expect(terminalPath(text, text.indexOf('12'), '')).toBe('./config.yaml');
    expect(terminalPath(text, text.indexOf('retry'), '')).toBe('');
    expect(terminalPath(text, 0, 'C:\\work\\disk.json:7')).toBe('C:\\work\\disk.json');
    expect(selectedPath("'./run output/my file.sh':25")).toBe('./run output/my file.sh');
    expect(selectedPath('"model data.py:25"')).toBe('model data.py');
    expect(selectedPath('~/checkpoints/')).toBe('~/checkpoints/');
    expect(selectedPath('..')).toBe('..');
    for (const input of ['/tmp/a\n/tmp/b', 'https://example.org/test.py', 'a\0.pdf', 'not a path', '']) {
      expect(selectedPath(input)).toBe('');
    }
  });

  it('offers previews for common cloud workspace files', () => {
    for (const name of ['a.PY', 'a.yml', 'a.yaml', 'foo.json', 'foo.jsonl', '.env', '/opt/.env.local', 'Dockerfile', 'x.md']) expect(canPreview(name)).toBe(true);
    expect(canPreview('archive.zip')).toBe(false);
    expect(canPreview('config.yaml.bak')).toBe(false);
  });

  it('keeps bookmarks and a bounded, deduplicated visit history per server', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k), setItem: (k: string, v: string) => store.set(k, v) });
    updateShortcuts('A', '/work', 'star');
    for (let i = 0; i < 20; i++) updateShortcuts('A', '/' + i, 'visit');
    const last = updateShortcuts('A', '/12', 'visit');
    expect(last.recent).toHaveLength(12);
    expect(last.recent.slice(0, 2)).toEqual(['/12', '/19']);
    expect(new Set(last.recent).size).toBe(12);
    expect(readShortcuts('B')).toEqual({ recent: [], favorites: [] });
    expect(updateShortcuts('A', '', 'clear')).toEqual({ recent: [], favorites: ['/work'] });
    expect(updateShortcuts('A', '/work', 'star').favorites).toEqual([]);
  });
});
