import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Copy, FolderOpen, History, Search, SquareTerminal, X } from 'lucide-react';
import { deferred } from './Deferred';
import { desktop } from './desktop-api';
import { selectedPath, type FileAction } from './remote-paths';
import { codeBlock, lineSpan, singleLine, textStats, wordSpan, type CopyOptions, type Span } from './terminal-copy';

const maxQuery = 2048;
const OutputHistory = deferred(() => import('./OutputHistory').then(m => m.OutputHistory));

export type Snapshot = {
  text: string;
  offset: number;
  touch?: boolean;
  screenFirst?: boolean;
  query?: string;
  join: boolean;
};

interface Props {
  run?: (command: string, enter: boolean) => void;
  onFile?: FileAction;
  snapshot: Snapshot;
  title: string;
  tmuxId?: string;
  options: CopyOptions;
  copy: (text: string) => Promise<boolean>;
  notice: string;
  close: () => void;
}

function rangeAt(node: Text, span: Span) {
  const range = document.createRange();
  range.setStart(node, span.start);
  range.setEnd(node, span.end);
  return range;
}

function caretAt(node: Text, x: number, y: number) {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (pos?.offsetNode === node) return pos.offset;
  const range = doc.caretRangeFromPoint?.(x, y);
  if (range?.startContainer === node) return range.startOffset;
}

export function CopyMode({ snapshot, title, tmuxId, options, copy, notice, close, onFile, run }: Props) {
  const [reader, read] = useState<'timeline' | 'cards'>();
  const dialog = useRef<HTMLDialogElement>(null);
  const view = useRef<HTMLPreElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const left = useRef<HTMLButtonElement>(null);
  const right = useRef<HTMLButtonElement>(null);
  const [history, setHistory] = useState<string>();
  const [error, setError] = useState('');
  const [local, setLocal] = useState(!tmuxId || !!snapshot.touch || !!snapshot.screenFirst);
  const loading = !local && history === undefined && !error;
  const text = local ? snapshot.text : history ?? '';
  const [query, setQuery] = useState(snapshot.query?.slice(0, maxQuery) ?? '');
  const [span, setSpan] = useState<Span | null>(null);
  const selected = useRef<Span | null>(null);
  const [touch, setTouch] = useState(!!snapshot.touch || import.meta.env.MODE === 'android');
  const [hint, setHint] = useState('');
  const [match, setMatch] = useState(0);
  const [matches, setMatches] = useState<Span[]>([]);
  const drag = useRef<{ side: 'start' | 'end'; x: number; y: number } | null>(null);
  const finger = useRef<{ id: number; x: number; y: number; anchor: number; moved: boolean } | null>(null);
  const frame = useRef(0);

  function positionHandles() {
    const node = view.current?.firstChild as Text | null;
    const bounds = view.current?.getBoundingClientRect();
    const parent = dialog.current?.getBoundingClientRect();
    const selection = selected.current;
    if (!bounds || !parent || !node || !selection || selection.end > node.length) return;
    for (const [handle, pos] of [[left.current, selection.start], [right.current, selection.end]] as const) {
      if (!handle) continue;
      const rect = rangeAt(node, { start: pos, end: pos }).getBoundingClientRect();
      handle.hidden = rect.bottom < bounds.top || rect.top > bounds.bottom;
      handle.style.left = Math.max(0, Math.min(parent.width - 36, rect.left - parent.left - 18)) + 'px';
      handle.style.top = (handle === left.current ? rect.top - 32 : rect.bottom - 4) - parent.top + 'px';
    }
  }

  function select(next: Span | null, reveal = false) {
    const node = view.current?.firstChild as Text | null;
    const selection = window.getSelection();
    if (!node || !selection || !view.current) return;
    if (selection.anchorNode === node || next) selection.removeAllRanges();
    setHint('');
    if (next && next.end > next.start && next.end <= node.length) {
      const range = rangeAt(node, next);
      selection.addRange(range);
      if (reveal) {
        const rect = rangeAt(node, { start: next.start, end: next.start }).getBoundingClientRect();
        const box = view.current.getBoundingClientRect();
        view.current.scrollTop += rect.top - box.top - box.height / 3;
      }
    } else next = null;
    selected.current = next;
    setSpan(next);
    positionHandles();
  }

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => { modal.close(); cancelAnimationFrame(frame.current); };
  }, []);
  useEffect(() => {
    if (!tmuxId || local || history !== undefined) return;
    let cancelled = false;
    setError('');
    void desktop.terminalSnapshot(tmuxId, snapshot.join).then(data => {
      if (!cancelled) setHistory(data);
    }).catch(() => {
      if (!cancelled) { setError('读取 tmux 历史失败，已显示本地快照'); setLocal(true); }
    });
    return () => { cancelled = true; };
  }, [tmuxId, local, history, snapshot.join]);

  useLayoutEffect(() => {
    const pre = view.current!;
    selected.current = null; setSpan(null); setHint('');
    pre.focus({ preventScroll: true });
    pre.scrollTop = pre.scrollHeight;
    if (text && snapshot.touch && local) select(wordSpan(text, snapshot.offset, options.word), true);
    const observer = new ResizeObserver(positionHandles);
    observer.observe(pre);
    return () => observer.disconnect();
  }, [text, local]);
  useLayoutEffect(positionHandles, [span, touch]);
  function syncSelection() {
    const node = view.current?.firstChild;
    const selection = window.getSelection();
    if (!text || !(node instanceof Text) || !selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!range.intersectsNode(node)) return;
    // A drag can finish in the padding or outside the pre. Use only the
    // intersection with the snapshot, including a backwards selection.
    const start = range.startContainer === node ? range.startOffset : 0;
    const end = range.endContainer === node ? range.endOffset : node.length;
    const next = !range.collapsed && end > start ? { start, end } : null;
    // Android can collapse the native range when the finger or IME lifts.
    // Keep the last useful offsets for the handles and the footer buttons.
    if (!next && touch) return;
    if (next?.start !== selected.current?.start || next?.end !== selected.current?.end) {
      selected.current = next;
      setSpan(next); setHint('');
    }
    return next;
  }
  useEffect(() => {
    document.addEventListener('selectionchange', syncSelection);
    return () => document.removeEventListener('selectionchange', syncSelection);
  }, [touch, text]);

  function dragText(event: React.PointerEvent<HTMLPreElement>) {
    const press = finger.current;
    const node = view.current?.firstChild;
    if (!press || press.id !== event.pointerId || !(node instanceof Text)) return;
    const dx = Math.abs(event.clientX - press.x);
    const dy = Math.abs(event.clientY - press.y);
    if (!press.moved) {
      if (Math.max(dx, dy) < 7) return;
      // Leave vertical swipes to the native scroller.
      if (dy > dx) { finger.current = null; return; }
      press.moved = true;
    }
    const offset = caretAt(node, event.clientX, event.clientY);
    if (offset === undefined || offset === press.anchor) return;
    const start = Math.min(press.anchor, offset), end = Math.max(press.anchor, offset);
    if (start !== selected.current?.start || end !== selected.current?.end) select({ start, end });
  }
  useEffect(() => {
    const results: Span[] = [];
    if (query && text) {
      const re = new RegExp(query.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&'), 'gi');
      for (const hit of text.matchAll(re)) {
        results.push({ start: hit.index!, end: hit.index! + hit[0].length });
        if (results.length === 10000) break;
      }
    }
    setMatches(results); setMatch(0);
    if (results.length) select(results[0], true);
    else if (query) select(null);
  }, [text, query]);

  function navigate(delta: number) {
    if (!matches.length) return;
    const index = (match + delta + matches.length) % matches.length;
    setMatch(index); select(matches[index], true);
  }
  function copyText(value?: string) {
    const current = selected.current;
    const content = value ?? (current ? text.slice(current.start, current.end) : '');
    if (!content) { setHint('请先选择文字'); return; }
    setHint('');
    void copy(content).then(ok => {
      if (ok && options.clearAfterCopy && current === selected.current) select(null);
    });
  }
  function copyCode() {
    const value = codeBlock(text, span?.start);
    if (value) copyText(value);
    else setHint('未识别到代码块，请选择代码后复制');
  }
  function adjust() {
    const pointer = drag.current, pre = view.current;
    const node = pre?.firstChild as Text | null;
    const previous = selected.current;
    if (!pointer || !pre || !node || !previous) return;
    const box = pre.getBoundingClientRect();
    if (pointer.y < box.top + 24) pre.scrollTop -= 10;
    if (pointer.y > box.bottom - 24) pre.scrollTop += 10;
    const offset = caretAt(node, Math.max(box.left + 10, Math.min(box.right - 10, pointer.x)),
      Math.max(box.top + 5, Math.min(box.bottom - 5, pointer.y)));
    if (offset !== undefined) {
      const next = { ...previous, [pointer.side]: offset };
      if (next.start < next.end && next[pointer.side] !== previous[pointer.side]) select(next);
    }
    frame.current = requestAnimationFrame(adjust);
  }
  const contents = span ? text.slice(span.start, span.end) : '';
  const path = onFile && selectedPath(contents);
  const stats = useMemo(() => textStats(contents), [contents]);
  const status = contents ? '已选 ' + stats.chars + ' 字符 · ' + stats.lines + ' 行' : error || (touch ? '左右拖选，点按选词，上下滑动浏览' : '拖动选择文字');
  return <dialog ref={dialog} className="copy-mode" aria-label="复制模式" onCancel={e => { e.preventDefault(); close(); }}
    onKeyDown={e => {
      if (reader || e.nativeEvent.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF') { e.preventDefault(); search.current?.focus(); search.current?.select(); }
      if ((!e.ctrlKey && !e.metaKey) || (e.target === search.current && !(e.shiftKey && e.code === 'KeyC'))) return;
      if (e.code === 'KeyA') { e.preventDefault(); select({ start: 0, end: text.length }); }
      if (e.code === 'KeyC' || e.code === 'Insert') { e.preventDefault(); copyText(); }
    }}>
    <header><strong>复制模式</strong><span>{title}</span>
      {tmuxId && <button className="secondary" onClick={() => { setError(''); setLocal(!local); }}>{local ? '查看 tmux 历史' : '查看本地快照'}</button>}
      <button className="icon" aria-label="退出复制模式" onClick={close}><X size={18}/></button></header>
    <div className="copy-search">
      <div className="search-field"><Search size={16}/><input ref={search} placeholder="搜索快照" aria-label="搜索快照" maxLength={maxQuery} value={query}
        onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); navigate(e.shiftKey ? -1 : 1); } }}/>
        {query && <small>{matches.length ? match + 1 : 0}/{matches.length}{matches.length === 10000 && '+'}</small>}</div>
      <button className="icon" aria-label="上一处" disabled={!matches.length} onClick={() => navigate(-1)}><ChevronUp size={18}/></button>
      <button className="icon" aria-label="下一处" disabled={!matches.length} onClick={() => navigate(1)}><ChevronDown size={18}/></button>
      <button className="icon" aria-label="历史回放" title="历史回放" disabled={!text} onClick={() => read('timeline')}><History size={18}/></button>
      <button className="icon" aria-label="命令卡片" title="命令卡片" disabled={!text} onClick={() => read('cards')}><SquareTerminal size={18}/></button>
    </div>
    {reader && <OutputHistory text={text} title={title} cards={reader === 'cards'} copy={copy} live={close} run={run}
      dismiss={() => read(undefined)} jump={(start, end) => {
        read(undefined);
        requestAnimationFrame(() => { view.current?.focus(); select({ start, end: Math.max(start + 1, end) }, true); });
      }}/>}
    <pre ref={view} tabIndex={0} className={touch ? 'touch-select' : ''} onScroll={positionHandles}
      onPointerDown={e => {
        const isTouch = e.pointerType === 'touch';
        setTouch(isTouch);
        finger.current = null;
        if (!isTouch) { selected.current = null; setSpan(null); return; }
        const node = e.currentTarget.firstChild;
        if (!text || !e.isPrimary || !(node instanceof Text)) return;
        const anchor = caretAt(node, e.clientX, e.clientY);
        if (anchor !== undefined) finger.current = { id: e.pointerId, x: e.clientX, y: e.clientY, anchor, moved: false };
      }}
      onPointerMove={dragText}
      onPointerUp={dragText}
      onPointerCancel={() => { finger.current = null; }}
      onMouseUp={e => {
        if (touch || e.button !== 0) return;
        if (syncSelection() && options.autoCopy) copyText();
      }}
      onClick={e => {
        const node = view.current?.firstChild as Text | null;
        if (!touch || !node || !text) return;
        if (finger.current?.moved) { select(selected.current); return; }
        const offset = caretAt(node, e.clientX, e.clientY);
        if (offset !== undefined) select(wordSpan(text, offset, options.word));
      }}
      onContextMenu={e => { if (touch) e.preventDefault(); }}
    >{loading ? '正在读取 tmux 历史…' : text || '暂无可复制的文字'}</pre>
    {touch && span && (['start', 'end'] as const).map(side =>
      <button key={side} ref={side === 'start' ? left : right} className={'copy-handle ' + side} aria-label={side === 'start' ? '调整选区起点' : '调整选区终点'}
        onPointerDown={e => {
          e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { side, x: e.clientX, y: e.clientY };
        }}
        onPointerMove={e => {
          if (drag.current?.side !== side) return;
          drag.current.x = e.clientX; drag.current.y = e.clientY + (side === 'start' ? 20 : -20);
          cancelAnimationFrame(frame.current); adjust();
        }}
        onLostPointerCapture={() => { drag.current = null; cancelAnimationFrame(frame.current); }}/>)}
    <div className="copy-info">
      <output>{notice || hint || status}</output>
      {path && <button title={path} onPointerDown={e => e.preventDefault()} onClick={() => { close(); onFile?.(path, false); }}>
        <FolderOpen size={14}/>SFTP 打开</button>}
      <span>{local ? '本地快照' : 'tmux 历史'} · 终端继续运行</span>
    </div>
    <footer onPointerDown={e => e.preventDefault()}>
      <button disabled={!text} onClick={() => select({ start: 0, end: text.length })}>全选</button>
      <button disabled={!text} onClick={() => select(lineSpan(text, span?.start ?? (local ? snapshot.offset : text.length)))}>选中此行</button>
      <button disabled={!text} onClick={copyCode}>复制代码块</button>
      <button disabled={!span} onClick={() => copyText(singleLine(contents))}>复制为单行</button>
      <button className="primary" disabled={!span} onClick={() => copyText()}><Copy size={15}/>复制</button>
    </footer>
  </dialog>;
}
