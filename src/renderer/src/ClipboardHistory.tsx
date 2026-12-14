import { useState, useSyncExternalStore } from 'react';
import { ClipboardPaste, Copy, Trash2 } from 'lucide-react';
import { clipboardHistory as history } from './clipboard-history';
import { Dialog } from './TerminalTools';

export function ClipboardHistory({ enabled, title, copy, paste, close }: {
  enabled: boolean; title: string; copy: (text: string) => void; paste: (text: string) => void; close: () => void;
}) {
  const entries = useSyncExternalStore(history.subscribe, history.list);
  const [filter, setFilter] = useState('');
  const results = entries.filter(value => value.toLowerCase().includes(filter.toLowerCase()));
  return <Dialog title="剪贴板历史" close={close}>
    <p>{enabled ? '记录本窗口最近 30 条终端复制文本，关闭窗口即清空。' : '历史记录已关闭，可在终端设置中启用。'}</p>
    <div className="history-search">
      <input aria-label="搜索剪贴板历史" placeholder="搜索复制过的文字" value={filter} onChange={e => setFilter(e.target.value)}/>
      <button className="secondary" disabled={!entries.length} onClick={history.clear}>清空</button>
    </div>
    <p>粘贴到 {title}</p>
    <div className="history-list">
      {!results.length && <p>{entries.length ? '没有匹配的内容' : '暂无记录'}</p>}
      {results.map((text, i) => <section key={i}>
        <pre>{text}</pre>
        <div>
          <button className="icon" title="删除" aria-label="删除记录" onClick={() => history.remove(text)}><Trash2 size={15}/></button>
          <button className="secondary" onClick={() => copy(text)}><Copy size={14}/>复制</button>
          <button className="primary" onClick={() => paste(text)}><ClipboardPaste size={14}/>粘贴</button>
        </div>
      </section>)}
    </div>
  </Dialog>;
}
