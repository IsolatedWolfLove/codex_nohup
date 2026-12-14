import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, Copy, Download, File, Folder, History, RefreshCw, SquareTerminal, Star, Trash2, Upload } from 'lucide-react';
import { ContextMenu, type MenuPosition } from './ContextMenu';
import { desktop } from './desktop-api';
import { bytes } from './DownloadStatus';
import type { RemoteDirectory, RemoteFile } from '../../shared/contracts';
import { FilePreview } from './FilePreview';
import { RemotePathInput } from './RemotePathInput';
import { canPreview } from './file-preview';
import { joinRemote, readShortcuts, updateShortcuts, workingDirectory } from './remote-paths';
import { FileTransferSummary, TransferButton } from './TransferCenter';
import { TemporaryFiles } from './TemporaryFiles';
import { Dialog } from './TerminalTools';
import type { TransferQueue, TransferServer } from './transfers';
import type { OpenTerminal } from './use-workspace';

export interface FileLocation {
  server: TransferServer;
  tab?: OpenTerminal;
  home?: string;
  path?: string;
  preview?: string;
}
interface Props {
  location: FileLocation;
  queue: TransferQueue;
  showTransfers: () => void;
  createHere?: (dir: string) => void;
  onBack: () => void;
}

function message(error: unknown) { return error instanceof Error ? error.message : String(error); }

export function FileBrowser({ location, queue, showTransfers, createHere, onBack }: Props) {
  const { server, tab, home } = location;
  const { id, scope } = server;
  const [directory, setDirectory] = useState<RemoteDirectory | null>(null);
  const [path, setPath] = useState('');
  const [filePath, setFilePath] = useState('');
  const [loading, setLoading] = useState(true);
  const [picking, setPicking] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [deleting, setDeleting] = useState<RemoteFile>();
  const [menu, setMenu] = useState<MenuPosition & { file: RemoteFile }>();
  const [preview, setPreview] = useState(location.preview);
  const [temporary, setTemporary] = useState(false);
  const [shortcuts, setShortcuts] = useState(() => readShortcuts(scope));
  const [showPaths, setShowPaths] = useState(false);
  const [selected, setSelected] = useState(new Set<string>());
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const generation = useRef(0);
  const mounted = useRef(true);
  const current = directory?.path || '';
  const starred = shortcuts.favorites.includes(current);
  const busy = loading || mutating;
  const all = !!directory?.entries.length && selected.size === directory.entries.length;

  function remember(action: 'visit' | 'star' | 'clear', value = current) {
    try { setShortcuts(updateShortcuts(scope, value, action)); }
    catch { setStatus('无法在当前设备保存目录记录'); }
  }
  async function load(target: string, fallback = false, refresh = false) {
    const request = ++generation.current;
    const valid = () => mounted.current && generation.current === request;
    setLoading(true); setError(''); setMenu(undefined);
    if (!refresh) { setDeleting(undefined); setStatus(''); setShowPaths(false); }
    try {
      let result: RemoteDirectory;
      try { result = await desktop.listFiles(id, target); }
      catch (e) {
        if (!fallback || !target || !valid()) throw e;
        result = await desktop.listFiles(id, '');
        if (valid()) setStatus('无法进入终端目录，已回到登录目录 · ' + message(e));
      }
      if (!valid()) return;
      setDirectory(result); setPath(result.path);
      if (!refresh) {
        setFilePath(''); setSelected(new Set()); remember('visit', result.path);
      } else {
        setSelected(prev => new Set(result.entries.filter(f => prev.has(f.path)).map(f => f.path)));
      }
    } catch (e) { if (valid()) setError(message(e)); }
    finally { if (valid()) setLoading(false); }
  }
  useEffect(() => {
    mounted.current = true;
    const request = ++generation.current;
    void (async () => {
      const initial = location.path ?? await workingDirectory(tab);
      if (mounted.current && generation.current === request) await load(initial, true);
    })();
    return () => { mounted.current = false; generation.current++; };
  }, [location]);

  useEffect(() => {
    // Only prompt when the user is still viewing this server's file page.
    // In the terminal leave completed files ready for export in the queue.
    queue.onReady = task => {
      if (task.server.id === id && !temporary && !preview && !mutating && !picking && document.visibilityState === 'visible' &&
          !document.querySelector('dialog[open], .modal-backdrop')) void queue.save(task.id);
    };
    queue.onUploaded = task => {
      if (task.server.id === id && !busy && !temporary && task.path === current.replace(/\/$/, '') + '/' + task.path.split('/').pop()) {
        void load(current, false, true);
      }
    };
    return () => { queue.onReady = undefined; queue.onUploaded = undefined; };
  }, [queue, id, current, busy, temporary, preview, mutating, picking]);

  async function resolve(value: string) {
    const base = (!value || value.startsWith('~') || !current) && !home ? (await desktop.listFiles(id, '')).path : home || '';
    return joinRemote(value, current, base);
  }
  function openFile(file: RemoteFile) {
    if (file.isDir) void load(file.path);
    else setPreview(file.path);
  }
  async function copyPath(value: string) {
    try { await desktop.clipboardSetText(value); setStatus('路径已复制'); setError(''); }
    catch (e) { setError(message(e)); }
  }
  function download(entries: { path: string; isDir: boolean }[]) {
    try {
      const count = queue.download(server, entries);
      setStatus('已添加 ' + count + ' 个下载任务，可返回终端继续工作'); setError('');
      setSelected(new Set());
    } catch (e) { setError(message(e)); }
  }
  async function upload() {
    if (!directory || busy || picking) return;
    setPicking(true); setError(''); setStatus('');
    try {
      const count = await queue.upload(server, directory.path);
      if (mounted.current && count) setStatus('已添加 ' + count + ' 个上传任务，可返回终端继续工作');
    } catch (e) { if (mounted.current) setError(message(e)); }
    finally { if (mounted.current) setPicking(false); }
  }
  async function remove() {
    if (!deleting || busy) return;
    setMutating(true); setError(''); setStatus('');
    try {
      await desktop.deleteFile(id, deleting.path);
      if (mounted.current) { await load(current, false, true); setStatus('已删除 ' + deleting.name); }
    } catch (e) {
      if (mounted.current) { await load(current, false, true); setError(message(e)); }
    } finally { if (mounted.current) { setDeleting(undefined); setMutating(false); } }
  }

  return <main className="files-page file-browser">
    <header className="files-header">
      <button onClick={() => { if (!temporary) onBack(); else { setTemporary(false); void load(current, false, true); } }} disabled={mutating}>
        <ArrowLeft size={16}/>{temporary ? '返回文件' : '返回终端'}</button>
      <div><h1>{temporary ? '临时文件清理' : 'SFTP 文件'}</h1><small>{server.name}</small></div>
      <TransferButton queue={queue} open={showTransfers}/>
    </header>
    {temporary ? <TemporaryFiles id={id} server={server.name} onBusy={setMutating}/> :
      <section className="files-content" aria-label="远端文件浏览器">
        <form className="files-path" onSubmit={event => {
          event.preventDefault();
          if (!mutating) void resolve(path).then(dir => load(dir)).catch(e => setError(message(e)));
        }}>
          <button type="button" aria-label="上一级目录" disabled={busy || !directory || directory.parent === current} onClick={() => void load(directory!.parent)}><ArrowUp size={17}/></button>
          <RemotePathInput connectionId={id} directory={directory} value={path} onChange={setPath} directoriesOnly home={home} label="远端目录路径" placeholder="输入远端目录路径" />
          <button disabled={busy}>前往</button>
          <button type="button" aria-label="刷新目录" disabled={busy} onClick={() => void load(current, false, true)}><RefreshCw size={16}/></button>
        </form>
        <div className="files-tools">
          <button disabled={busy || !directory || picking} onClick={() => void upload()}><Upload size={15}/>{picking ? '选择中…' : '上传文件'}</button>
          <button disabled={busy || !current || !createHere} onClick={() => createHere?.(current)}><SquareTerminal size={15}/>在此处打开终端</button>
          <button title={starred ? '取消收藏' : '收藏当前目录'} aria-label={starred ? '取消收藏' : '收藏当前目录'} aria-pressed={starred} disabled={busy || !current} onClick={() => remember('star')}>
            <Star size={15} fill={starred ? 'currentColor' : 'none'}/></button>
          <button aria-expanded={showPaths} onClick={() => setShowPaths(!showPaths)}><History size={15}/>收藏和最近</button>
          <button disabled={mutating} onClick={() => setTemporary(true)}><Trash2 size={15}/>临时文件</button>
        </div>
        {showPaths && <div className="directory-history">
          <strong>收藏目录</strong>
          {!shortcuts.favorites.length && <small>点击星标收藏当前目录</small>}
          {shortcuts.favorites.map(dir => <button key={dir} onClick={() => void load(dir)}><Star size={14}/>{dir}</button>)}
          <div><strong>最近访问</strong><button onClick={() => remember('clear')}>清空记录</button></div>
          {shortcuts.recent.map(dir => <button key={dir} onClick={() => void load(dir)}><Folder size={14}/>{dir}</button>)}
        </div>}
        <form className="files-direct" onSubmit={event => {
          event.preventDefault();
          void resolve(filePath).then(path => download([{ path, isDir: false }])).catch(e => setError(message(e)));
        }}>
          <RemotePathInput connectionId={id} directory={directory} value={filePath} onChange={setFilePath} home={home} name="file" label="远端文件完整路径" placeholder="输入文件路径直接下载" required disabled={mutating}/>
          <button disabled={mutating || !filePath.trim()}><Download size={15}/>下载</button>
        </form>
        <FileTransferSummary queue={queue} open={showTransfers} id={id}/>
        {error && <p className="message" role="alert">{error}</p>}
        {status && <p className="files-status" role="status">{status}</p>}
        <div className="file-selection">
          <label><input type="checkbox" aria-label="选择全部文件" checked={all} disabled={busy || !directory?.entries.length}
            onChange={() => setSelected(new Set(all ? [] : directory?.entries.map(f => f.path)))}/>
            {loading ? '正在读取目录…' : selected.size ? '已选 ' + selected.size + ' 项' : (directory?.entries.length ?? 0) + ' 个项目'}</label>
          {selected.size ? <button disabled={busy} onClick={() => download(directory!.entries.filter(f => selected.has(f.path)))}><Download size={15}/>下载所选</button> :
            <small>同名上传不会覆盖</small>}
        </div>
        <div className="files-list" aria-busy={loading}>
          {directory?.entries.map(entry => <div className="files-row" key={entry.path} onContextMenu={event => {
            event.preventDefault();
            if (!busy) setMenu({ x: event.clientX, y: event.clientY, file: entry });
          }}>
            <input type="checkbox" checked={selected.has(entry.path)} aria-label={'选择 ' + entry.name} disabled={busy}
              onChange={() => setSelected(prev => {
                const next = new Set(prev);
                if (next.has(entry.path)) next.delete(entry.path); else next.add(entry.path);
                return next;
              })}/>
            <button className="files-name" disabled={busy || (!entry.isDir && !canPreview(entry.name))} onClick={() => openFile(entry)} title={entry.path}>
              {entry.isDir ? <Folder size={18}/> : <File size={18}/>}<span>{entry.name}</span>
            </button>
            <span className="files-size">{entry.isDir ? '文件夹' : bytes(entry.size)}</span>
            <time className="files-date">{entry.modified ? new Date(entry.modified * 1000).toLocaleString() : ''}</time>
            <div className="files-actions">
              {entry.isDir && createHere && <button disabled={busy} title="在此处打开终端" aria-label={'在此处打开终端 ' + entry.name}
                onClick={() => createHere(entry.path)}><SquareTerminal size={15}/></button>}
              <button disabled={busy} title={entry.isDir ? '打包 ZIP' : '下载'} aria-label={(entry.isDir ? '打包 ZIP ' : '下载 ') + entry.name}
                onClick={() => download([entry])}><Download size={15}/><span>{entry.isDir ? '打包 ZIP' : '下载'}</span></button>
              <button className="danger" title="删除" disabled={busy} aria-label={'删除 ' + entry.name} onClick={() => setDeleting(entry)}><Trash2 size={15}/></button>
            </div>
          </div>)}
          {!loading && directory?.entries.length === 0 && <p className="empty">此目录为空</p>}
        </div>
        {menu && <ContextMenu position={menu} title="文件操作" close={() => setMenu(undefined)}>
          {menu.file.isDir && createHere && <button role="menuitem" onClick={() => createHere(menu.file.path)}><SquareTerminal size={15}/>在此处打开终端</button>}
          {menu.file.isDir ? <>
            <button role="menuitem" onClick={() => openFile(menu.file)}><Folder size={15}/>进入目录</button>
            <button role="menuitem" onClick={() => remember('star', menu.file.path)}><Star size={15}/>{shortcuts.favorites.includes(menu.file.path) ? '取消收藏' : '收藏目录'}</button>
          </> : canPreview(menu.file.name) && <button role="menuitem" onClick={() => openFile(menu.file)}><File size={15}/>预览文件</button>}
          <button role="menuitem" onClick={() => void copyPath(menu.file.path)}><Copy size={15}/>复制完整路径</button>
          <button role="menuitem" onClick={() => download([menu.file])}><Download size={15}/>{menu.file.isDir ? '打包 ZIP' : '下载'}</button>
        </ContextMenu>}
        {deleting && <Dialog title="确认永久删除？" busy={mutating} close={() => setDeleting(undefined)}>
          <p>{deleting.path}</p>{deleting.isDir && <p>文件夹及其内容将被永久删除。符号链接仅删除链接本身。</p>}
          <footer><button className="secondary" disabled={mutating} onClick={() => setDeleting(undefined)}>取消</button>
            <button className="secondary danger" disabled={mutating} onClick={() => void remove()}>{mutating ? '正在删除…' : '确认删除'}</button></footer>
        </Dialog>}
      </section>}
    {preview && <FilePreview connectionId={id} path={preview} onClose={() => setPreview(undefined)}
      onSaved={() => void load(current, false, true)} onDownload={() => { download([{ path: preview, isDir: false }]); setPreview(undefined); }}/>}
  </main>;
}
