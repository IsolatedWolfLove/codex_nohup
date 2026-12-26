import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Settings2 } from 'lucide-react';
import { Dialog } from './TerminalTools';
import { readShortcuts, shortcutData, type MobileShortcut } from './mobile-shortcuts';
import { useLazyView } from './use-lazy-view';

const loadSettings = () => import('./ShortcutDialog').then(module => module.ShortcutDialog);

function ShortcutSettings({ keys, close }: { keys: MobileShortcut[]; close: () => void }) {
  const { View, failed, retry } = useLazyView(loadSettings);
  if (View) return <View keys={keys} close={close}/>;
  return <Dialog title="手机快捷键" close={close}>
    {failed ? <button className="secondary" onClick={retry}>加载失败，点此重试</button> : <p>正在加载…</p>}
  </Dialog>;
}

export function MobileKeys({ send, paste, copy, children }: { send: (data: string) => void; paste: () => void; copy: () => void; children?: ReactNode }) {
  const [keys, setKeys] = useState(readShortcuts);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const update = () => setKeys(readShortcuts());
    window.addEventListener('nohop:shortcuts', update);
    window.addEventListener('storage', update);
    return () => { window.removeEventListener('nohop:shortcuts', update); window.removeEventListener('storage', update); };
  }, []);
  return <>
    <div className="mobile-keys" aria-label="终端快捷键">
      {children}
      {keys.map(key => <button key={key.id} onPointerDown={event => event.preventDefault()} onClick={() => send(shortcutData(key))}>{key.label}</button>)}
      <button onPointerDown={event => event.preventDefault()} onClick={paste}>粘贴</button>
      <button onPointerDown={event => event.preventDefault()} onClick={copy}>复制选区</button>
      <button aria-label="自定义快捷键" onClick={() => setEditing(true)}><Settings2 size={16}/>设置</button>
    </div>
    {editing && createPortal(<ShortcutSettings keys={keys} close={() => setEditing(false)}/>, document.body)}
  </>;
}
