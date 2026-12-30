import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { Terminal } from '@xterm/xterm';
import { ClipboardPaste, Copy, Download, FolderOpen, Paperclip, Search } from 'lucide-react';
import { openTerminalFiles } from './terminal-attachments';
import { terminalPath, type FileAction } from './remote-paths';
import { desktop } from './desktop-api';
import { practicing } from './guide/events';
import { Dialog } from './TerminalTools';
import type { Snapshot } from './CopyMode';
import { deferred } from './Deferred';
import { useCopyOptions } from './CopySettings';
import { ClipboardHistory } from './ClipboardHistory';
import { clipboardHistory } from './clipboard-history';
import { bindCopyEvents, type MenuState } from './terminal-copy-events';
import { codeBlock, needsConfirmation, singleLine, textStats, wordSeparator } from './terminal-copy';
import type { OpenTerminal } from './use-workspace';
import { tabDescription } from './workspace';

const CopyMode = deferred(() => import('./CopyMode').then(m => m.CopyMode));
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
let pendingCopy = Promise.resolve();

export function useTerminalClipboard(
  item: OpenTerminal, server: string, scope: string, focused: boolean,
  terminal: RefObject<Terminal | null>, reset: () => void,
  upload: (data: string) => Promise<void>,
  onFile?: FileAction,
) {
  const { options, access, grant } = useCopyOptions(scope);
  const [notice, setNotice] = useState('');
  const [history, setHistory] = useState(false);
  const [pinned, setPinned] = useState('');
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [paste, setPaste] = useState<string | null>(null);
  const [request, setRequest] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const control = useRef<ReturnType<typeof bindCopyEvents> | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const live = useRef({ options, access, focused, snapshot, paste, request, reset, upload });
  live.current = { options, access, focused, snapshot, paste, request, reset, upload };

  const hint = useCallback((value: string) => {
    clearTimeout(timer.current);
    setNotice(value);
    timer.current = setTimeout(() => setNotice(''), 2200);
  }, []);
  const copy = useCallback(async (value: string) => {
    if (!value) { hint('请先选择文字'); return false; }
    const instance = terminal.current;
    const write = pendingCopy.then(() => desktop.clipboardSetText(value));
    pendingCopy = write.catch(() => {});
    try {
      await write;
      if (live.current.options.history) clipboardHistory.add(value);
      if (terminal.current === instance && live.current.options.feedback) hint('已复制 ' + textStats(value).chars + ' 个字符');
      return true;
    } catch (error) {
      if (terminal.current === instance) hint('复制失败 · ' + message(error));
      return false;
    }
  }, [terminal, hint]);
  const insert = useCallback((value: string) => {
    control.current?.clear(); live.current.reset(); terminal.current?.paste(value); terminal.current?.focus();
  }, [terminal]);
  const pasteText = useCallback((value: string) => {
    if (!value) { hint('剪贴板没有可粘贴的文字'); return; }
    if (live.current.options.confirmPaste && needsConfirmation(value)) setPaste(value);
    else insert(value);
  }, [hint, insert]);
  const pasteClipboard = useCallback((plain = false) => {
    const instance = terminal.current;
    setMenu(null); instance?.focus();
    void (async () => {
      if (!plain) {
        const image = await desktop.clipboardGetImage();
        if (terminal.current !== instance) return;
        if (image) { await live.current.upload(image); return; }
      }
      const text = await desktop.clipboardGetText();
      if (terminal.current === instance) pasteText(text);
    })().catch(error => hint(message(error)));
  }, [terminal, pasteText, hint]);

  const bind = useCallback((t: Terminal, surface: HTMLElement) => {
    t.options.wordSeparator = wordSeparator(live.current.options.word);
    let lastRequest = -Infinity;
    const events = bindCopyEvents(t, surface, {
      history: () => { setMenu(null); setHistory(true); },
      options: () => live.current.options, copy, paste: pasteClipboard, pasteText, hint, menu: setMenu, pinned: setPinned,
      image: file => {
        if (practicing) { hint('模拟环境仅支持内置示例附件'); return; }
        if (file.size > 20 * 1024 * 1024) { hint('截图不能超过 20 MiB'); return; }
        const reader = new FileReader();
        reader.onload = () => { if (terminal.current === t) void live.current.upload(String(reader.result).split(',')[1]); };
        reader.onerror = () => hint('无法读取截图');
        reader.readAsDataURL(file);
      },
      open: data => {
        if (data.touch) t.textarea?.blur();
        setMenu(null); setNotice(''); setSnapshot(data);
      },
      remote: value => {
        const state = live.current;
        if (!state.focused || state.access === 'off' || state.request || state.paste || state.snapshot ||
            !document.hasFocus() || !surface.getClientRects().length || document.visibilityState !== 'visible' ||
            document.querySelector('dialog[open], .connection-overlay, .modal-backdrop') ||
            performance.now() - lastRequest < 750) return;
        lastRequest = performance.now();
        if (state.access === 'allow') void copy(value);
        else setRequest(value);
      },
    });
    control.current = events;
    const open = (event: Event) => { if ((event as CustomEvent).detail === item.id) events.open(); };
    window.addEventListener('nohop:copy-mode', open);
    const showHistory = (event: Event) => { if ((event as CustomEvent).detail === item.id) setHistory(true); };
    window.addEventListener('nohop:history', showHistory);
    return {
      ...events,
      stop() { events.stop(); setRequest(null); setPaste(null); },
      dispose() {
        window.removeEventListener('nohop:copy-mode', open);
        window.removeEventListener('nohop:history', showHistory);
        events.dispose(); control.current = null; clearTimeout(timer.current);
      },
    };
  }, [copy, pasteClipboard, pasteText, hint, item.id, terminal]);
  useEffect(() => { if (terminal.current) terminal.current.options.wordSeparator = wordSeparator(options.word); }, [terminal, options.word]);
  useEffect(() => {
    if (!focused) { setMenu(null); setRequest(null); setPaste(null); }
  }, [focused]);
  useEffect(() => { if (access !== 'ask') setRequest(null); }, [access]);
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const node = menuRef.current;
    node.style.left = Math.max(4, Math.min(menu.x, window.innerWidth - node.offsetWidth - 6)) + 'px';
    node.style.top = Math.max(4, Math.min(menu.y, window.innerHeight - node.offsetHeight - 6)) + 'px';
    const dismiss = (e: PointerEvent) => { if (!node.contains(e.target as Node)) setMenu(null); };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setMenu(null); terminal.current?.focus(); }
    };
    const close = () => setMenu(null);
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [menu, terminal]);

  const handleCopy = (value: string) => {
    setMenu(null); control.current?.copy(value); terminal.current?.focus();
  };
  function restoreFocus() {
    requestAnimationFrame(() => {
      if (live.current.focused && !document.querySelector('dialog[open]')) terminal.current?.focus();
    });
  }
  function finishPaste(confirm: boolean) {
    setPaste(null);
    if (confirm && paste) insert(paste);
    if (import.meta.env.MODE !== 'android') restoreFocus();
  }
  function allow(remember: boolean) {
    setRequest(null);
    if (!request || access !== 'ask') return;
    if (remember && !grant('allow')) { hint('未能保存授权，请重试'); return; }
    void copy(request);
  }
  const remotePath = menu && onFile ? terminalPath(menu.snapshot.text, menu.snapshot.offset, menu.selected) : '';
  const ui = <>
    {pinned && !snapshot && <button className="copy-pinned" title="取消原选区 (Esc)" onClick={() => control.current?.clear()}>
      已固定原选区 · {pinned}　×
    </button>}
    {notice && !snapshot && <div className="copy-toast" role="status">{notice}</div>}
    {menu && createPortal(<div ref={menuRef} className="terminal-context-menu" role="menu" aria-label="复制与粘贴"
      onContextMenu={e => e.preventDefault()} onPointerDown={e => e.preventDefault()}>
      <button role="menuitem" disabled={!menu.selected} onClick={() => handleCopy(menu.selected)}><Copy size={15}/>复制<kbd>Ctrl ⇧ C</kbd></button>
      <button role="menuitem" disabled={!menu.selected} onClick={() => handleCopy(singleLine(menu.selected))}>复制为单行</button>
      <button role="menuitem" disabled={!menu.line} onClick={() => handleCopy(menu.line)}>复制当前行</button>
      <button role="menuitem" onClick={() => {
        const value = codeBlock(menu.snapshot.text, menu.snapshot.offset);
        if (value) handleCopy(value); else { setMenu(null); hint('未识别到代码块，请选择代码后复制'); }
      }}>复制代码块</button>
      <button role="menuitem" onClick={() => { setMenu(null); terminal.current?.selectAll(); terminal.current?.focus(); }}>全选</button>
      {remotePath && onFile && <>
        <hr/>
        <button role="menuitem" title={remotePath} onClick={() => { setMenu(null); onFile(remotePath, false); }}><FolderOpen size={15}/>用 SFTP 打开或预览</button>
        <button role="menuitem" title={remotePath} onClick={() => { setMenu(null); onFile(remotePath, true); }}><Download size={15}/>下载此路径</button>
      </>}
      <hr/>
      <button role="menuitem" onClick={() => pasteClipboard()}><ClipboardPaste size={15}/>粘贴<kbd>Ctrl ⇧ V</kbd></button>
      <button role="menuitem" onClick={() => pasteClipboard(true)}>粘贴为纯文本</button>
      <button role="menuitem" onClick={() => { setMenu(null); openTerminalFiles(item.id); }}><Paperclip size={15}/>发文件给 AI</button>
      <button role="menuitem" onClick={() => { setMenu(null); setHistory(true); }}>剪贴板历史<kbd>Ctrl ⇧ H</kbd></button>
      <hr/>
      <button role="menuitem" disabled={!menu.selected} onClick={() => { setSnapshot({ ...menu.snapshot, query: menu.selected }); setMenu(null); }}><Search size={15}/>搜索选中文字</button>
      <button role="menuitem" onClick={() => { setSnapshot(menu.snapshot); setMenu(null); }}>进入复制模式</button>
    </div>, document.body)}
    {snapshot && <CopyMode snapshot={snapshot} dismiss={() => setSnapshot(null)} title={server + ' · ' + tabDescription(item)} tmuxId={item.backend === 'tmux' ? item.id : undefined} onFile={onFile}
      run={(command, enter) => {
        setSnapshot(null);
        insert(command);
        if (enter) terminal.current?.input('\r', true);
        restoreFocus();
      }}
      options={options} copy={copy} notice={notice} close={() => {
        setSnapshot(null);
        if (!snapshot.touch && import.meta.env.MODE !== 'android') restoreFocus();
      }}/>}
    {history && <ClipboardHistory enabled={options.history} title={server + ' · ' + tabDescription(item)}
      close={() => { setHistory(false); restoreFocus(); }}
      copy={text => { setHistory(false); void copy(text); restoreFocus(); }}
      paste={text => { setHistory(false); pasteText(text); restoreFocus(); }}/>}
    {paste && <Dialog title="确认粘贴多行文字" close={() => finishPaste(false)}>
      <p>{server} · {tabDescription(item)}　换行可能直接执行命令。</p>
      <pre className="clipboard-preview">{paste.slice(0, 2048)}{paste.length > 2048 ? '…（仅预览前 2048 个字符）' : ''}</pre>
      <footer><button className="secondary" onClick={() => finishPaste(false)}>取消</button><button className="primary" onClick={() => finishPaste(true)}>确认粘贴</button></footer>
    </Dialog>}
    {request && <section className="remote-copy" role="region" aria-label="远程剪贴板请求">
      <strong>允许「{server} · {tabDescription(item)}」写入剪贴板？</strong>
      <pre className="clipboard-preview">{request.slice(0, 320)}{request.length > 320 ? '…' : ''}</pre>
      <div><button className="secondary" onClick={() => setRequest(null)}>拒绝</button>
        <button className="secondary" onClick={() => allow(true)}>此连接始终允许</button>
        <button className="primary" onClick={() => allow(false)}>允许一次</button></div>
    </section>}
  </>;
  return { bind, ui, copy: () => {
      const events = control.current;
      if (events?.hasSelection()) events.copy();
      else events?.open();
    },
    paste: () => pasteClipboard(),
    send(data: string) {
      if (data === '\x03' && control.current?.ctrlC()) return;
      if (data === '\x1b' && control.current?.hasSelection()) { control.current.clear(); return; }
      control.current?.clear();
      terminal.current?.input(data, true); terminal.current?.focus();
    } };
}
