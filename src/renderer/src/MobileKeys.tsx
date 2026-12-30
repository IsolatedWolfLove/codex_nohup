import { haptic } from './feedback';
import { guideAction } from './guide/events';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ComposerProps } from './Composer';
import { createPortal } from 'react-dom';
import { Disc3, Settings2, TextCursorInput } from 'lucide-react';
import { deferred } from './Deferred';
import { Dialog } from './TerminalTools';
import { readShortcuts, shortcutData, type MobileShortcut } from './mobile-shortcuts';
import { useLazyView } from './use-lazy-view';

const loadSettings = () => import('./ShortcutDialog').then(module => module.ShortcutDialog);
const Composer = deferred(() => import('./Composer').then(m => m.Composer));
const Wheel = deferred(() => import('./ShortcutWheel').then(m => m.ShortcutWheel));

function ShortcutSettings({ keys, close }: { keys: MobileShortcut[]; close: () => void }) {
  const { View, failed, retry } = useLazyView(loadSettings);
  if (View) return <View keys={keys} close={close}/>;
  return <Dialog title="手机快捷键" close={close}>
    {failed ? <button className="secondary" onClick={retry}>加载失败，点此重试</button> : <p>正在加载…</p>}
  </Dialog>;
}

export function MobileKeys({ send, paste, copy, children, draft, target, submit, codexRun }: Omit<ComposerProps, 'dismiss'> & {
  send: (data: string) => void; paste: () => void; copy: () => void; children?: ReactNode;
}) {
  const [keys, setKeys] = useState(readShortcuts);
  const [composing, compose] = useState(false);
  const dock = useRef<{ id: number; key: number; x: number; y: number; moved: boolean; selecting: boolean; scroll: number; timer: number }>(undefined);
  useEffect(() => () => clearTimeout(dock.current?.timer), []);
  const suppress = useRef(false);
  function stopDock(bar: HTMLElement) {
    clearTimeout(dock.current?.timer);
    dock.current = undefined;
    bar.querySelector('.aimed')?.classList.remove('aimed');
  }
  const [editing, setEditing] = useState(false);
  const [wheel, showWheel] = useState<number>();
  useEffect(() => {
    const update = () => setKeys(readShortcuts());
    window.addEventListener('nohop:shortcuts', update);
    window.addEventListener('storage', update);
    return () => { window.removeEventListener('nohop:shortcuts', update); window.removeEventListener('storage', update); };
  }, []);
  return <>
    <div className="mobile-keys" aria-label="终端快捷键"
      onPointerDown={() => { if (!dock.current) suppress.current = false; }}
      onPointerMove={e => {
        const d = dock.current;
        if (!d || d.id !== e.pointerId) return;
        if (!d.moved && Math.hypot(d.x - e.clientX, d.y - e.clientY) < 8) return;
        d.moved = true;
        if (!d.selecting) {
          clearTimeout(d.timer);
          e.currentTarget.scrollLeft = d.scroll + d.x - e.clientX;
          return;
        }
        const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-dock]');
        const key = hit && e.currentTarget.contains(hit) ? Number(hit.dataset.dock) : -1;
        if (d.key === key) return;
        d.key = key;
        e.currentTarget.querySelector('.aimed')?.classList.remove('aimed');
        if (key !== -1) { hit!.classList.add('aimed'); haptic('select'); }
      }}
      onPointerUp={e => {
        const d = dock.current;
        if (!d || d.id !== e.pointerId) return;
        stopDock(e.currentTarget);
        suppress.current = d.moved;
        if (d.moved && d.selecting && keys[d.key]) send(shortcutData(keys[d.key]));
      }}
      onPointerCancel={e => stopDock(e.currentTarget)}
      onLostPointerCapture={e => { if (dock.current?.id === e.pointerId) stopDock(e.currentTarget); }}
      onClickCapture={e => { if (suppress.current && e.detail) { suppress.current = false; e.stopPropagation(); e.preventDefault(); } }}>
      <button className="compose-trigger" aria-label="多行输入" onClick={() => compose(true)}><TextCursorInput size={17}/></button>
      <button className="wheel-trigger" aria-label="拇指轮盘" title="拇指轮盘" style={{ touchAction: 'none' }}
        onPointerDown={e => {
          if (e.isPrimary && !e.button) { e.preventDefault(); showWheel(e.pointerId); }
        }} onClick={e => { if (!e.detail) showWheel(-1); }}><Disc3 size={17}/></button>
      {children}
      {keys.map((key, index) => <button key={key.id} data-dock={index}
        data-guide={key.kind === 'text' ? key.text.trim() === 'ls reports' && key.enter ? 'reports' : undefined
          : key.key === 'Enter' && !key.ctrl && !key.alt && !key.shift ? 'enter'
          : key.ctrl && !key.alt && !key.shift ? ({ c: 'interrupt', u: 'clear-line' } as Record<string, string>)[key.key.toLowerCase()] : undefined}
        onPointerDown={e => {
          e.preventDefault();
          if (!e.isPrimary || e.button || e.pointerType !== 'touch' || document.documentElement.dataset.speed === 'fast') return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const button = e.currentTarget;
          const timer = window.setTimeout(() => {
            if (!dock.current || dock.current.moved) return;
            dock.current.selecting = true;
            button.classList.add('aimed'); haptic('select');
          }, 260);
          dock.current = { id: e.pointerId, x: e.clientX, y: e.clientY, key: index,
            moved: false, selecting: false, scroll: button.parentElement!.scrollLeft, timer };
        }} onClick={() => {
          haptic('tap');
          const data = shortcutData(key);
          send(data);
          if (data === '\x03') guideAction('interrupt');
          if (data === '\x15') guideAction('clear-line');
          if (data.endsWith('\r')) guideAction('enter');
        }}>{key.label}</button>)}
      <button onPointerDown={event => event.preventDefault()} onClick={paste}>粘贴</button>
      <button onPointerDown={event => event.preventDefault()} onClick={copy}>复制选区</button>
      <button aria-label="自定义快捷键" onClick={() => setEditing(true)}><Settings2 size={16}/>设置</button>
    </div>
    {composing && createPortal(<Composer draft={draft} target={target} submit={submit} codexRun={codexRun} dismiss={() => compose(false)}/>, document.body)}
    {editing && createPortal(<ShortcutSettings keys={keys} close={() => setEditing(false)}/>, document.body)}
    {wheel !== undefined && createPortal(<Wheel keys={keys} send={send} pointer={wheel} dismiss={() => showWheel(undefined)}/>, document.body)}
  </>;
}
