import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, Copy, Download, File, Folder, History, Paperclip, RefreshCw, SquareTerminal, Star, Trash2, Upload } from 'lucide-react';
import { ContextMenu, type MenuPosition } from './ContextMenu';
import { desktop } from './desktop-api';
import { homePath, requestDirectory } from './directory-requests';
import { bytes } from './DownloadStatus';
import type { ConnectionInfo, RemoteDirectory, RemoteFile } from '../../shared/contracts';
import { FilePreview } from './FilePreview';
import { RemotePathInput } from './RemotePathInput';
import { canPreview } from './file-preview';
import { joinRemote, readShortcuts, updateShortcuts, workingDirectory } from './remote-paths';
import { DownloadAction, FileTransferSummary, TransferButton } from './TransferCenter';
import { TemporaryFiles } from './TemporaryFiles';
import { Dialog } from './TerminalTools';
import { transferHandle, type TransferQueue, type TransferServer } from './transfers';
import { createPortal } from 'react-dom';
import { tabDescription } from './workspace';
import type { OpenTerminal } from './use-workspace';

export interface FileLocation {
  server: TransferServer;
  info: ConnectionInfo;
  tab?: OpenTerminal;
  home?: string;
  path?: string;
  preview?: string;
}
interface Props {
  location: FileLocation;
  stale: boolean;
  queue: TransferQueue;
  showTransfers: () => void;
  createHere?: (dir: string) => void;
  targets: OpenTerminal[];
  onAttach: (terminalId: string, paths: string[]) => void;
  onBack: () => void;
}

function message(error: unknown) { return error instanceof Error ? error.message : String(error); }

const pageSize = 50;
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' });

export function FileBrowser({ location, stale, queue, showTransfers, createHere, targets, onAttach, onBack }: Props) {
  const { server, tab, home } = location;
  const id = transferHandle(server);
  const scope = server.scope;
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
  const [attaching, setAttaching] = useState<{ files: RemoteFile[]; target: string; error?: string }>();
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState('');
  const [uploadRefresh, setUploadRefresh] = useState<{ path: string }>();
  const [expanded, setExpanded] = useState(false);
  const browser = useRef<HTMLElement>(null);
  const reading = useRef<ReturnType<typeof requestDirectory> | undefined>(undefined);
  const generation = useRef(0);
  const mounted = useRef(true);
  const current = directory?.path || '';
  const starred = shortcuts.favorites.includes(current);
  const busy = stale || loading || mutating;
  function attach(files: RemoteFile[]) {
    if (files.some(file => file.isDir)) {
      setError('请只勾选要发给 AI 的文件，取消勾选文件夹。');
      return;
    }
    setError('');
    const target = targets.find(t => t.id === tab?.id) ?? targets[0];
    setAttaching({ files, target: target?.id ?? '' });
  }
  const matches = useMemo(() => {
    const value = filter.trim().toLocaleLowerCase();
    const files = directory?.entries ?? [];
    return value ? files.filter(item => item.name.toLocaleLowerCase().includes(value)) : files;
  }, [directory, filter]);
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const index = Math.min(pages - 1, page);
  const rows = useMemo(() => matches.slice(index * pageSize, (index + 1) * pageSize), [matches, index]);
  const all = matches.length > 0 && selected.size >= matches.length && matches.every(file => selected.has(file.path));
  function changePage(value: number) {
    setPage(Math.max(0, Math.min(pages - 1, value)));
    setMenu(undefined);
    browser.current?.scrollTo(0, 0);
  }
  const pager = pages > 1 && <nav aria-label="文件分页" className="file-pages">
    <button type="button" disabled={busy || index === 0} onClick={() => changePage(index - 1)}>上一页</button>
    <select aria-label="文件页码" disabled={busy} value={index} onChange={event => changePage(Number(event.target.value))}>
      {Array.from({ length: pages }, (_, i) => <option key={i} value={i}>{i + 1} / {pages}</option>)}
    </select>
    <button type="button" disabled={busy || index === pages - 1} onClick={() => changePage(index + 1)}>下一页</button>
  </nav>;

  function remember(action: 'visit' | 'star' | 'clear', value = current) {
    try { setShortcuts(updateShortcuts(scope, value, action)); }
    catch { setStatus('无法在当前设备保存目录记录'); }
  }
  async function load(target: string, fallback = false, refresh = false) {
    const request = ++generation.current;
    reading.current?.release();
    const read = (path: string) => {
      const entry = requestDirectory(id, path);
      reading.current = entry;
      return entry.result.finally(() => {
        entry.release();
        if (reading.current === entry) reading.current = undefined;
      });
    };
    const valid = () => mounted.current && generation.current === request;
    setLoading(true); setError(''); setMenu(undefined);
    if (!refresh) { setDeleting(undefined); setStatus(''); setShowPaths(false); }
    try {
      let result: RemoteDirectory;
      try {
        if (/^~(?:[\\/]|$)/.test(target)) target = target.replace(/^~[\\/]*/, '') || '.';
        result = await read(target);
      }
      catch (e) {
        if (!fallback || !target || !valid()) throw e;
        result = await read('');
        if (valid()) setStatus('无法进入终端目录，已回到登录目录 · ' + message(e));
      }
      if (!valid()) return;
      setDirectory(result); setPath(result.path);
      if (!refresh) {
        setFilter(''); setPage(0); browser.current?.scrollTo(0, 0);
        setFilePath(''); setSelected(new Set()); remember('visit', result.path);
      } else {
        setSelected(prev => new Set(result.entries.filter(f => prev.has(f.path)).map(f => f.path)));
      }
    } catch (e) { if (valid()) setError(message(e)); }
    finally { if (valid()) setLoading(false); }
  }
  useEffect(() => {
    if (stale) return;
    mounted.current = true;
    const request = ++generation.current;
    void (async () => {
      const initial = location.path ?? await workingDirectory(tab);
      if (mounted.current && generation.current === request) await load(initial, true);
    })();
    return () => { mounted.current = false; generation.current++; reading.current?.release(); };
  }, [location, stale]);

  useEffect(() => {
    if (stale) return;
    // Only prompt when the user is still viewing this server's file page.
    // In the terminal leave completed files ready for export in the queue.
    let prompt: number | undefined;
    queue.onReady = task => {
      if (transferHandle(task.server) !== id || temporary || preview || mutating || picking) return;
      // Leave time to click the next row, even when the first file is tiny.
      window.clearTimeout(prompt);
      prompt = window.setTimeout(() => {
        if (document.visibilityState !== 'visible' || document.querySelector('dialog[open], .modal-backdrop')) return;
        if (!queue.snapshot().some(t => t.id !== task.id && ['running', 'queued', 'ready'].includes(t.state))) void queue.save(task.id);
      }, 750);
    };
    queue.onUploaded = task => {
      if (transferHandle(task.server) === id && task.path === current.replace(/\/$/, '') + '/' + task.path.split('/').pop()) {
        setUploadRefresh({ path: current });
      }
    };
    return () => { window.clearTimeout(prompt); queue.onReady = undefined; queue.onUploaded = undefined; };
  }, [queue, id, current, stale, busy, temporary, preview, mutating, picking]);

  useEffect(() => {
    if (!uploadRefresh || busy || temporary) return;
    if (uploadRefresh.path !== current) { setUploadRefresh(undefined); return; }
    const timer = window.setTimeout(() => {
      setUploadRefresh(undefined);
      void load(current, false, true);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [uploadRefresh, current, busy, temporary]);

  async function resolve(value: string) {
    const base = (!value || value.startsWith('~') || !current) && !home ? await homePath(id) : home || '';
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
      queue.download(server, entries);
      setStatus(''); setError('');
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

  return <main ref={browser} className={`files-page file-browser${expanded ? ' tools-expanded' : ''}`}>
    <header className="files-header">
      <button onClick={() => { if (stale || !temporary) onBack(); else { setTemporary(false); void load(current, false, true); } }} disabled={!!preview || (!stale && mutating)}>
        <ArrowLeft size={16}/>{!stale && temporary ? '返回文件' : '返回终端'}</button>
      <div><h1>{temporary ? '临时文件清理' : 'SFTP 文件'}</h1><small>{server.name}</small></div>
      {!stale && !temporary && <button className="compact-toggle" aria-label="更多文件操作" aria-expanded={expanded} type="button"
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '更多'}</button>}
      <TransferButton queue={queue} open={showTransfers}/>
    </header>
    {stale ? <section className="files-content"><p role="alert">原 SSH 连接已失效，文件操作已停用。请返回终端，确认服务器后重新打开文件管理。</p></section> :
      temporary ? <TemporaryFiles id={id} server={server.name} onBusy={setMutating}/> :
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
        <FileTransferSummary queue={queue} open={showTransfers} server={server}/>
        {error && <p className="message" role="alert">{error}</p>}
        {status && <p className="files-status" role="status">{status}</p>}
        {((directory?.entries.length ?? 0) > pageSize || filter) && <div className="file-navigation">
          <input type="search" value={filter} placeholder="筛选本目录" aria-label="筛选本目录" onChange={event => {
            setFilter(event.target.value); setPage(0);
          }}/>
          {pager}
        </div>}
        <div className="file-selection">
          <label><input type="checkbox" aria-label={filter ? '选择全部匹配文件' : '选择全部文件'} checked={all} disabled={busy || !matches.length}
            onChange={() => setSelected(previous => {
              const next = new Set(previous);
              for (const file of matches) {
                if (all) next.delete(file.path); else next.add(file.path);
              }
              return next;
            })}/>
            {loading ? '正在读取目录…' : selected.size ? '已选 ' + selected.size + ' 项' : (filter ? '匹配 ' : '') + matches.length + ' 个项目'}</label>
          {selected.size ? <>
            <button disabled={busy} onClick={() => attach(directory!.entries.filter(f => selected.has(f.path)))}><Paperclip size={15}/>发给 AI</button>
            <button disabled={busy} onClick={() => download(directory!.entries.filter(f => selected.has(f.path)))}><Download size={15}/>下载所选</button>
          </> :
            <small>同名上传不会覆盖</small>}
        </div>
        <div className="files-list" aria-busy={loading}>
          {rows.map(entry => <div className="files-row" key={entry.path} onContextMenu={event => {
            event.preventDefault();
            if (!busy) setMenu({ x: event.clientX, y: event.clientY, file: entry });
          }}>
            <input type="checkbox" checked={selected.has(entry.path)} aria-label={'选择 ' + entry.name} disabled={busy}
              onChange={() => setSelected(prev => {
                const next = new Set(prev);
                if (next.has(entry.path)) next.delete(entry.path); else next.add(entry.path);
                return next;
              })}/>
            <button data-guide={entry.isDir ? 'directory' : 'file'} className="files-name" disabled={busy || (!entry.isDir && !canPreview(entry.name))} onClick={() => openFile(entry)} title={entry.path}>
              {entry.isDir ? <Folder size={18}/> : <File size={18}/>}<span>{entry.name}</span>
            </button>
            <span className="files-size">{entry.isDir ? '文件夹' : bytes(entry.size)}</span>
            <time className="files-date">{entry.modified ? Math.abs(entry.modified) <= 8640000000000 ? dates.format(entry.modified * 1000) : '—' : ''}</time>
            <div className="files-actions">
              {entry.isDir && createHere && <button disabled={busy} title="在此处打开终端" aria-label={'在此处打开终端 ' + entry.name}
                onClick={() => createHere(entry.path)}><SquareTerminal size={15}/></button>}
              <DownloadAction queue={queue} server={server} file={entry} busy={busy} start={() => download([entry])} open={showTransfers}/>
              <button className="danger" title="删除" disabled={busy} aria-label={'删除 ' + entry.name} onClick={() => setDeleting(entry)}><Trash2 size={15}/></button>
            </div>
          </div>)}
          {!loading && directory && matches.length === 0 && <p className="empty">{filter ? '没有匹配的文件' : '此目录为空'}</p>}
        </div>
        {rows.length > 8 && pager}
        {menu && <ContextMenu position={menu} title="文件操作" close={() => setMenu(undefined)}>
          {menu.file.isDir && createHere && <button role="menuitem" onClick={() => createHere(menu.file.path)}><SquareTerminal size={15}/>在此处打开终端</button>}
          {menu.file.isDir ? <>
            <button role="menuitem" onClick={() => openFile(menu.file)}><Folder size={15}/>进入目录</button>
            <button role="menuitem" onClick={() => remember('star', menu.file.path)}><Star size={15}/>{shortcuts.favorites.includes(menu.file.path) ? '取消收藏' : '收藏目录'}</button>
          </> : canPreview(menu.file.name) && <button role="menuitem" onClick={() => openFile(menu.file)}><File size={15}/>预览文件</button>}
          {!menu.file.isDir && <button role="menuitem" onClick={() => attach([menu.file])}><Paperclip size={15}/>发给 AI</button>}
          <button role="menuitem" onClick={() => void copyPath(menu.file.path)}><Copy size={15}/>复制完整路径</button>
          <button role="menuitem" onClick={() => download([menu.file])}><Download size={15}/>{menu.file.isDir ? '打包 ZIP' : '下载'}</button>
        </ContextMenu>}
        {attaching && createPortal(<Dialog title="发给 AI" className="attach-remote" close={() => setAttaching(undefined)}>
          <label>目标会话 · {server.name}
            <select value={attaching.target} disabled={!targets.length}
              onChange={event => setAttaching({ ...attaching, target: event.target.value, error: '' })}>
              {!targets.some(t => t.id === attaching.target) && <option value="">请选择已连接的会话</option>}
              {targets.map(t => <option key={t.id} value={t.id}>{tabDescription(t)}</option>)}
            </select>
          </label>
          <ul className="attachment-list">{attaching.files.map(file => <li key={file.path}><File size={16}/><bdi>{file.path}</bdi></li>)}</ul>
          <p>{targets.length ? '文件已在此服务器上。只插入路径，由你按回车提交。' : '请先在主窗口打开此服务器的 AI 终端。'}</p>
          {attaching.error && <p className="message" role="alert">{attaching.error}</p>}
          <footer>
            <button className="secondary" onClick={() => setAttaching(undefined)}>取消</button>
            <button className="primary" disabled={!targets.some(t => t.id === attaching.target)} onClick={() => {
              try { onAttach(attaching.target, attaching.files.map(f => f.path)); }
              catch (error) { setAttaching({ ...attaching, error: message(error) }); }
            }}>插入路径</button>
          </footer>
        </Dialog>, document.body)}
        {deleting && <Dialog title="确认永久删除？" busy={mutating} close={() => setDeleting(undefined)}>
          <p>{deleting.path}</p>{deleting.isDir && <p>文件夹及其内容将被永久删除。符号链接仅删除链接本身。</p>}
          <footer><button className="secondary" disabled={mutating} onClick={() => setDeleting(undefined)}>取消</button>
            <button className="secondary danger" disabled={mutating} onClick={() => void remove()}>{mutating ? '正在删除…' : '确认删除'}</button></footer>
        </Dialog>}
      </section>}
    {preview && <FilePreview stale={stale} connectionId={id} path={preview} onClose={() => setPreview(undefined)}
      onSaved={() => void load(current, false, true)} onDownload={() => { download([{ path: preview, isDir: false }]); setPreview(undefined); }}/>}
  </main>;
}
