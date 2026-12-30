import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Terminal } from '@xterm/xterm';
import { desktop } from './desktop-api';
import { errorMessage } from './error-message';
import { pasteAttachments, quotePaths } from './terminal-attachments';
import { guideAction } from './guide/events';
import { usePracticeFields } from './guide/fields';
import type { OpenTerminal } from './use-workspace';

// A picker or a clipboard upload may finish after a tab was replaced.
// Confirm that the original xterm instance is still active before pasting.
export function useTerminalAttachments(
  item: OpenTerminal,
  active: boolean,
  terminal: RefObject<Terminal | null>,
  reset: () => void,
) {
  const activeRef = useRef(active);
  const { question } = usePracticeFields();
  activeRef.current = active;
  const uploading = useRef<string | null>(null);
  const [imageProgress, setImageProgress] = useState('');
  const [imageNotice, setImageNotice] = useState('');
  const cancelImage = useCallback(() => {
    const request = uploading.current;
    if (!request) return;
    uploading.current = null;
    setImageProgress('');
    setImageNotice('已取消截图上传');
    void desktop.cancelDownload(request).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!active) cancelImage();
    return cancelImage;
  }, [active, cancelImage, item.id]);
  useEffect(() => {
    if (!imageNotice) return;
    const timer = window.setTimeout(() => setImageNotice(''), 4800);
    return () => window.clearTimeout(timer);
  }, [imageNotice]);
  const uploadImage = useCallback(async (data: string) => {
    const instance = terminal.current;
    if (!instance || !activeRef.current || uploading.current) return;
    const request = crypto.randomUUID();
    uploading.current = request;
    setImageNotice('');
    setImageProgress('正在准备截图…');
    const live = () => uploading.current === request && terminal.current === instance && activeRef.current;
    const off = desktop.onDownloadProgress(progress => {
      if (live() && progress.requestId === request && progress.total) {
        setImageProgress('正在上传截图 · ' + Math.floor((progress.transferred || 0) * 100 / progress.total) + '%');
      }
    });
    try {
      const path = await desktop.uploadImageTask(item.id, data, request);
      if (!live()) return;
      // A quoted path only, never an Enter or an unescaped shell fragment.
      const text = quotePaths([path], item.backend).trimEnd();
      reset();
      instance.paste(text);
      setImageNotice('截图路径已粘贴，请确认后提交。');
    } catch (error) { if (live()) setImageNotice(errorMessage(error)); }
    finally {
      off();
      if (uploading.current === request) { uploading.current = null; setImageProgress(''); }
    }
  }, [item.id, item.backend, terminal, reset]);

  function insert(paths: string[]) {
    const instance = terminal.current;
    if (!instance || !activeRef.current) throw Error('原终端已关闭');
    reset();
    pasteAttachments(paths, item.backend, text => instance.paste(text + (question || '')));
    guideAction('inserted');
    if (!question) setImageNotice('已插入 ' + paths.length + ' 个文件路径，补充问题后按回车提交。');
    if (import.meta.env.MODE !== 'android') requestAnimationFrame(() => {
      if (terminal.current === instance && activeRef.current && !document.querySelector('dialog[open]')) instance.focus();
    });
  }

  return { imageProgress, imageNotice, cancelImage, uploadImage, insert };
}
