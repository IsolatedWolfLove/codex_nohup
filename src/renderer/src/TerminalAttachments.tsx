import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, Check, File, Images, Paperclip, RotateCcw, Upload, X } from 'lucide-react';
import type { DownloadProgress, UploadChoice } from '../../shared/contracts';
import { desktop } from './desktop-api';
import { practicing } from './guide/events';
import { bytes, DownloadStatus } from './DownloadStatus';
import { Dialog } from './TerminalTools';
import { attachmentEvent, type AttachmentRequest } from './terminal-attachments';

declare global {
  interface Window {
    nohopCamera?: { capture(id: string): void; album(id: string): void; discard(id: string): void };
  }
}

type Source = 'files' | 'capture' | 'album';
type Photo = { id: string; preview: string; width: number; height: number; size: number };
type Attachment = UploadChoice & { photo?: Photo };
type Batch = {
  id: string; terminalId: string; source: Source; tokens: string[]; uploaded: Map<string, string>;
  request?: string; off?: () => void;
};
const photos = (import.meta.env.MODE === 'android' || import.meta.env.DEV) && !practicing;
const photoLabels = photos ? {
  capture: { title: '拍照上传', again: '重拍', waiting: '等待相机返回照片…' },
  album: { title: '从相册选择', again: '重选', waiting: '正在选择和处理图片…' },
} : undefined;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function releaseTokens(tokens: string[]) {
  if (tokens.length) void desktop.releaseTerminalFiles(tokens).catch(() => {});
}

export function TerminalAttachments({ terminalId, target, focused, disabled, local, mobile, ready, insert }: {
  terminalId: string; target: string; focused: boolean; disabled: boolean; local: boolean; mobile: boolean; ready: boolean;
  insert: (paths: string[]) => void;
}) {
  const current = useRef<Batch | null>(null);
  const [source, setSource] = useState<Source>();
  const [pending, setPending] = useState<AttachmentRequest>();
  const [items, setItems] = useState<Attachment[]>([]);
  const [progress, setProgress] = useState<{ index: number; value: DownloadProgress }>();
  const [error, setError] = useState('');

  const release = useCallback(() => {
    const batch = current.current;
    if (!batch) return;
    current.current = null;
    batch.off?.();
    if (batch.request) void desktop.cancelDownload(batch.request).catch(() => {});
    if (batch.source === 'files') releaseTokens(batch.tokens);
    else if (photos) window.nohopCamera?.discard(batch.id);
  }, []);
  const close = useCallback(() => {
    release();
    setSource(undefined); setPending(undefined); setItems([]); setProgress(undefined); setError('');
  }, [release]);

  // Opening a native picker blurs the WebView. Only a real change of terminal
  // (including split-pane focus) should invalidate the selection.
  useLayoutEffect(() => release, [release]);
  useLayoutEffect(() => {
    if ((source || pending) && (!focused || (current.current && current.current.terminalId !== terminalId) ||
        (pending && pending.id !== terminalId))) close();
  }, [terminalId, source, pending, focused, close]);
  useLayoutEffect(() => {
    if (!source && !pending) return;
    return desktop.onTerminalEvent(event => {
      if ((event.type === 'disconnected' && terminalId.startsWith(event.connectionId + ':')) ||
          ((event.type === 'exit' || event.type === 'error') && event.terminalId === terminalId)) close();
    });
  }, [terminalId, source, pending, close]);
  useLayoutEffect(() => {
    if (!pending?.paths || !ready || !focused || pending.id !== terminalId) return;
    setPending(undefined);
    insert(pending.paths);
  }, [pending, ready, focused, terminalId, insert]);

  async function choose(kind: Source) {
    if (disabled || current.current?.request) return;
    release();
    setSource(kind); setItems([]); setError(''); setProgress(undefined);
    const batch: Batch = { id: crypto.randomUUID(), terminalId, source: kind, tokens: [], uploaded: new Map() };
    current.current = batch;
    try {
      if (kind === 'files') {
        const files = await desktop.selectTerminalFiles(terminalId);
        batch.tokens = files.map(item => item.id);
        if (current.current !== batch) { releaseTokens(batch.tokens); return; }
        if (!files.length) close();
        else setItems(files);
        return;
      }
      if (!photos) return;
      if (!window.nohopCamera) throw Error('相机和相册不可用，请更新 Android 安装包');
      batch.off = window.runtime.EventsOn('nohop:photo', (result: { id: string; photos?: Photo[]; error?: string }) => {
        if (current.current !== batch || result?.id !== batch.id) return;
        batch.off?.(); batch.off = undefined;
        if (result.error) setError(result.error);
        else if (!result.photos?.length) close();
        else if (result.photos.some(p => !p.preview || !p.size || p.size > 20 * 1024 * 1024)) {
          setError('图片无效或超过 20 MiB，请重新选择');
        } else {
          setItems(result.photos.map((photo, i) => ({
            id: photo.id, size: photo.size, name: '图片 ' + (i + 1) + '.jpg', photo,
          })));
        }
      });
      window.nohopCamera[kind](batch.id);
    } catch (e) {
      if (current.current === batch) { release(); setError(message(e)); }
    }
  }

  useLayoutEffect(() => {
    if (!focused) return;
    const handle = (event: Event) => {
      const { id, paths } = (event as CustomEvent<AttachmentRequest>).detail;
      if (id !== terminalId || source || pending || disabled) return;
      if (paths && !ready) setPending({ id, paths });
      else if (paths) insert(paths);
      else void choose('files');
      event.preventDefault();
    };
    window.addEventListener(attachmentEvent, handle);
    return () => window.removeEventListener(attachmentEvent, handle);
  });

  async function upload() {
    const batch = current.current;
    if (!batch || batch.request || !items.length || !focused || !ready || disabled || batch.terminalId !== terminalId) return;
    setError('');
    try {
      for (const [index, item] of items.entries()) {
        if (batch.uploaded.has(item.id)) continue;
        const requestId = crypto.randomUUID();
        batch.request = requestId;
        setProgress({ index, value: { requestId, stage: 'uploading', total: item.size, transferred: 0 } });
        batch.off = desktop.onDownloadProgress(value => {
          if (current.current === batch && batch.request === requestId && value.requestId === requestId)
            setProgress({ index, value });
        });
        const path = photos && item.photo
          ? await desktop.uploadCameraPhoto(terminalId, item.id, requestId)
          : await desktop.uploadTerminalFile(terminalId, item.id, requestId);
        if (current.current !== batch) return;
        batch.off(); batch.off = undefined;
        batch.request = undefined;
        if (!path) throw Error('未返回有效路径，请重试');
        batch.uploaded.set(item.id, path);
      }
      insert(items.map(item => batch.uploaded.get(item.id)!));
      close();
    } catch (e) {
      if (current.current !== batch) return;
      batch.off?.(); batch.off = undefined; batch.request = undefined;
      setProgress(undefined);
      setError(message(e));
    }
  }

  const labels = source && source !== 'files' ? photoLabels?.[source] : undefined;
  const single = photos && items.length === 1 ? items[0].photo : undefined;
  const busy = disabled || !!source || !!pending;
  return <>
    {mobile && <>
      {photos && <>
        <button type="button" className="camera-key" disabled={busy} aria-label="拍照上传"
          onPointerDown={event => event.preventDefault()} onClick={() => void choose('capture')}><Camera size={17}/>拍照</button>
        <button type="button" className="attachment-key" disabled={busy} aria-label="从相册选择"
          onPointerDown={event => event.preventDefault()} onClick={() => void choose('album')}><Images size={17}/>相册</button>
      </>}
      <button type="button" className="attachment-key" disabled={busy} aria-label="发文件给 AI"
        onPointerDown={event => event.preventDefault()} onClick={() => void choose('files')}><Paperclip size={17}/>文件</button>
    </>}
    {pending && createPortal(<Dialog title="发给 AI" close={close}>
      <p role="status">正在等待目标终端就绪…</p><strong>{target}</strong>
      <footer><button className="secondary" onClick={close}>取消</button></footer>
    </Dialog>, document.body)}
    {source && createPortal(<Dialog title={labels?.title ?? '发文件给 AI'} className="photo-dialog" close={close}>
      <div className="photo-target"><span>目标会话</span><strong>{target}</strong></div>
      {single ? <>
        <img className="photo-preview" src={'data:image/jpeg;base64,' + single.preview} alt="待上传的图片"
          onError={() => { setItems([]); setError('无法预览图片，请重新选择'); }}/>
        <small>{single.width} × {single.height} · JPEG · {bytes(single.size)}</small>
      </> : items.length ? <>
        <ul className="attachment-list">{items.map((item, i) =>
          <li key={item.id} aria-current={progress?.index === i}>
            {photos && item.photo ? <img src={'data:image/jpeg;base64,' + item.photo.preview} alt={item.name}
              onError={() => { setItems([]); setError('无法预览图片，请重新选择'); }}/> : <File size={18}/>}
            <div><bdi>{item.name}</bdi><small>{photos && item.photo && item.photo.width + ' × ' + item.photo.height + ' · '}{bytes(item.size)}</small></div>
            {current.current?.uploaded.has(item.id) && <Check size={16} aria-label="已完成"/>}
            {!progress && items.length > 1 && <button type="button" className="icon" aria-label={'移除 ' + item.name}
              onClick={() => setItems(prev => prev.filter(file => file !== item))}><X size={16}/></button>}
          </li>)}</ul>
        {items.length > 1 && <small>共 {items.length} 项 · {bytes(items.reduce((total, item) => total + item.size, 0))}</small>}
      </> : !error && <p role="status">{labels?.waiting ?? '正在选择文件…'}</p>}
      {progress && items[progress.index] ? <DownloadStatus progress={progress.value}
        filename={(items.length > 1 ? (progress.index + 1) + '/' + items.length + ' · ' : '') + items[progress.index].name}/> :
        !!items.length && <p>{local ? '本机会话直接插入文件路径。' : '上传到此服务器后插入路径。'}由你按回车提交。</p>}
      {error && <p className="message" role="alert">{error}</p>}
      {!ready && !!items.length && <p role="status">正在等待目标终端就绪…</p>}
      <footer>
        <button type="button" className="secondary" onClick={close}>{progress ? '取消上传' : '取消'}</button>
        {!progress && (!!items.length || error) && <button type="button" className="secondary"
          onClick={() => void choose(source)}><RotateCcw size={15}/>{labels?.again ?? '重选'}</button>}
        {!progress && !!items.length && <button type="button" className="primary" disabled={!focused || !ready || disabled}
          onClick={() => void upload()}><Upload size={15}/>{local ? '插入路径' : error ? '重试上传' : '上传并插入'}</button>}
      </footer>
    </Dialog>, document.body)}
  </>;
}
