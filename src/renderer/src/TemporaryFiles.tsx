import { useEffect, useRef, useState } from 'react';
import { File, Image, RefreshCw, Trash2 } from 'lucide-react';
import type { TemporaryFile } from '../../shared/contracts';
import { desktop } from './desktop-api';
import { canPreview } from './file-preview';
import { FilePreview } from './FilePreview';
import { bytes } from './DownloadStatus';
import { Dialog } from './TerminalTools';

const size = (files: TemporaryFile[]) => bytes(files.reduce((n, file) => n + file.size, 0));
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function TemporaryFiles({ id, server, onBusy }: { id: string; server: string; onBusy: (busy: boolean) => void }) {
  const [files, setFiles] = useState<TemporaryFile[]>([]);
  const [selected, setSelected] = useState(new Set<string>());
  const [kind, setKind] = useState('all');
  const [age, setAge] = useState(0);
  const [loading, setLoading] = useState(true);
  const [cleaning, setCleaning] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [confirm, setConfirm] = useState<TemporaryFile[]>();
  const [preview, setPreview] = useState('');
  const generation = useRef(0);

  async function load() {
    const request = ++generation.current;
    setLoading(true); setSelected(new Set());
    try {
      const items = await desktop.listTemporaryFiles(id);
      if (request === generation.current) setFiles(items || []);
    } catch (e) {
      if (request === generation.current) { setError(message(e)); setFiles([]); }
    } finally { if (request === generation.current) setLoading(false); }
  }
  useEffect(() => {
    void load();
    return () => { generation.current++; };
  }, [id]);

  async function remove(items: TemporaryFile[]) {
    setConfirm(undefined); setCleaning(true); onBusy(true); setError(''); setStatus('');
    try {
      await desktop.cleanTemporaryFiles(id, items);
      setStatus('已清理 ' + items.length + ' 项，共 ' + size(items));
    } catch (e) { setError(message(e)); }
    finally {
      setCleaning(false); onBusy(false);
      await load();
    }
  }

  const cutoff = Date.now() / 1000 - age * 86400;
  const visible = files.filter(f => (kind === 'all' || f.kind === kind) && (!age || f.modified < cutoff));
  const marked = visible.filter(f => selected.has(f.path));
  const all = !!visible.length && marked.length === visible.length;
  const busy = loading || cleaning;
  return <section className="files-content temp-files">
    <div className="temp-stats">
      <h2>临时文件 <small>{files.length} 项 · {size(files)}</small></h2>
      <button disabled={busy} onClick={() => { setError(''); setStatus(''); void load(); }} aria-label="重新扫描"><RefreshCw className={loading ? 'spin' : ''} size={16}/></button>
    </div>
    <p className="files-status">只列出此服务器上 Nohop 上传的截图、照片和终端附件。删除后，对话和脚本中的对应路径会失效。</p>
    <div className="temp-tools">
      <select aria-label="文件来源" value={kind} disabled={busy} onChange={e => { setKind(e.target.value); setSelected(new Set()); }}>
        <option value="all">全部来源</option><option value="images">截图和照片</option><option value="uploads">终端附件</option>
      </select>
      <select aria-label="文件时间" value={age} disabled={busy} onChange={e => { setAge(Number(e.target.value)); setSelected(new Set()); }}>
        <option value={0}>全部时间</option>{[1, 7, 30, 90].map(days => <option key={days} value={days}>{days} 天前</option>)}
      </select>
    </div>
    <div className="temp-stats">
      <label><input type="checkbox" checked={all} disabled={busy || !visible.length}
        onChange={() => setSelected(new Set(all ? [] : visible.map(f => f.path)))}/>全选当前 {visible.length} 项</label>
      <button className="danger" disabled={busy || !marked.length} onClick={() => setConfirm(marked)}>
        <Trash2 size={15}/>{cleaning ? '清理中…' : '清理 ' + marked.length + ' 项 · ' + size(marked)}
      </button>
    </div>
    {error && <p role="alert" className="message">{error}</p>}
    {status && <p className="files-status" role="status">{status}</p>}
    {loading ? <p className="empty">正在扫描应用目录…</p> : <div className="files-list">
      {visible.map(file => {
        const name = file.path.split('/').pop()!;
        return <div key={file.path} className="temp-item">
          <input type="checkbox" aria-label={'选择 ' + name} checked={selected.has(file.path)} disabled={busy}
            onChange={() => setSelected(current => {
              const next = new Set(current);
              if (next.has(file.path)) next.delete(file.path); else next.add(file.path);
              return next;
            })}/>
          <button title={file.path} className="files-name" disabled={busy || !canPreview(name)} onClick={() => setPreview(file.path)}>
            {file.kind === 'images' ? <Image size={17}/> : <File size={17}/>}
            <span>{name}<small>{file.kind === 'images' ? '图片' : '终端附件'} · {new Date(file.modified * 1000).toLocaleString()}</small></span>
          </button>
          <small>{bytes(file.size)}</small>
        </div>;
      })}
      {!visible.length && <p className="empty">没有符合条件的临时文件</p>}
    </div>}
    {preview && <FilePreview connectionId={id} path={preview} onClose={() => setPreview('')}/>}
    {confirm && <Dialog title="永久删除所选临时文件？" close={() => setConfirm(undefined)}>
      <p>{server} · {confirm.length} 项 · {size(confirm)}</p>
      <ul className="remove-sample">{confirm.map(f => <li key={f.path}>{f.path}</li>)}</ul>
      <p>删除后无法撤销，请确认这些文件已不再使用。</p>
      <footer><button className="secondary" onClick={() => setConfirm(undefined)}>取消</button>
        <button className="secondary danger" onClick={() => void remove(confirm)}>确认清理</button></footer>
    </Dialog>}
  </section>;
}
