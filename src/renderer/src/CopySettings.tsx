import { useEffect, useState } from 'react';
import { clipboardHistory } from './clipboard-history';
import { parseCopyOptions, type CopyOptions } from './terminal-copy';

const preferencesKey = 'nohop.copy.v2';
type Permission = 'ask' | 'off' | 'allow';
const changes = 'nohop:copy-changed';
function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function readOptions() {
  const saved = read(preferencesKey);
  if (saved !== null) return parseCopyOptions(saved);
  // v1 persisted all defaults even when only an unrelated setting changed.
  const previous = parseCopyOptions(read('nohop.copy.v1'));
  if (previous.rightClick === 'smart') previous.autoCopy = false;
  return previous;
}
function permission(key: string): Permission {
  const saved = read(key);
  return saved === 'allow' || saved === 'off' ? saved : 'ask';
}

export function useCopyOptions(scope: string) {
  const key = 'nohop.osc52.v1.' + scope;
  const [options, setOptions] = useState(readOptions);
  const [access, setAccess] = useState(() => permission(key));
  const [error, setError] = useState('');
  useEffect(() => { if (!options.history) clipboardHistory.clear(); }, [options.history]);
  useEffect(() => {
    const sync = (event?: Event) => {
      if (event instanceof StorageEvent && event.key && event.key !== key && event.key !== preferencesKey) return;
      setOptions(readOptions()); setAccess(permission(key));
    };
    sync();
    window.addEventListener(changes, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(changes, sync); window.removeEventListener('storage', sync); };
  }, [key]);
  function save(name: string, value: string) {
    try {
      localStorage.setItem(name, value);
      window.dispatchEvent(new Event(changes));
      setError('');
      return true;
    } catch { setError('本地存储不可用，保存失败'); return false; }
  }
  return { options, access, error, grant: (value: Permission) => save(key, value),
    change: (patch: Partial<CopyOptions>) => save(preferencesKey, JSON.stringify({ ...options, ...patch })) };
}

export function CopySettings({ scope, server }: { scope: string; server: string }) {
  const { options, change, access, grant, error } = useCopyOptions(scope);
  return <details className="copy-settings">
    <summary>复制与粘贴</summary>
    {([['history', '保留本窗口复制历史'], ['autoCopy', '鼠标选中自动复制'], ['dragInApps', '程序接管鼠标时也可直接拖选'], ['smartCtrlC', '有选区时 Ctrl+C 复制'], ['feedback', '复制成功提示'],
      ['clearAfterCopy', options.rightClick === 'smart' ? '其他方式复制后也清除选区' : '复制后清除选区'], ['joinWrapped', '合并自动折行'], ['confirmPaste', '多行粘贴前确认']] as const).map(([key, label]) =>
      <label key={key}>{label}<input type="checkbox" checked={options[key]} onChange={e => change({ [key]: e.target.checked })}/></label>)}
    <small>需要在远程程序中拖动时可关闭直接拖选，或按住 Ctrl 拖动。Shift 拖动始终可以选字。</small>
    <label>右键行为<select value={options.rightClick} onChange={e => change({ rightClick: e.target.value as CopyOptions['rightClick'] })}>
      <option value="smart">智能复制粘贴</option><option value="menu">始终显示菜单</option><option value="putty">PuTTY 粘贴</option>
    </select></label>
    <small>{options.rightClick === 'smart' && '有选区时右键复制，成功后清除选区。无选区时右键粘贴纯文本。'}
      {options.rightClick === 'putty' && 'PuTTY 模式也会粘贴并上传剪贴板中的截图。'}Shift + 右键始终显示菜单。</small>
    <label>双击选择<select value={options.word} onChange={e => change({ word: e.target.value as CopyOptions['word'] })}>
      <option value="smart">智能选词</option><option value="default">终端默认</option><option value="space">按空白分隔</option>
    </select></label>
    <label>远程剪贴板<select disabled={!scope} value={access} onChange={e => grant(e.target.value as Permission)}>
      <option value="ask">每次询问</option><option value="off">禁止</option><option value="allow">允许写入</option>
    </select></label>
    <small>仅适用于当前连接「{server}」。OSC 52 只允许前台会话写入文本，不能读取本机剪贴板。</small>
    {error && <p role="alert">{error}</p>}
  </details>;
}
