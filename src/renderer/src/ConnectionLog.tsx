import { useState, useSyncExternalStore } from 'react';
import { CheckCircle2, CircleAlert, Copy } from 'lucide-react';
import { connectionLog, diagnosticText } from './diagnostics';
import { desktop } from './desktop-api';
import { Dialog } from './TerminalTools';

export function ConnectionLog({ dismiss }: { dismiss: () => void }) {
  const records = useSyncExternalStore(connectionLog.subscribe, connectionLog.snapshot);
  const [status, setStatus] = useState('');
  return <Dialog title="连接记录" close={dismiss} className="connection-log">
    <p>仅在本次运行中保留最近 50 条记录。复制诊断时会省略主机信息和原始错误。</p>
    {records.map((item, i) => <article key={i}>
      {item.error ? <CircleAlert size={17} color="var(--danger)"/> : <CheckCircle2 size={17} color="var(--success,#55ddb0)"/>}
      <div><strong>{item.host}</strong><small>{new Date(item.at).toLocaleTimeString()} · {item.stage} · 重试 {item.retries} 次</small>
        {item.error && <p>{item.error}</p>}</div>
      <button className="icon" title="复制脱敏诊断" aria-label="复制脱敏诊断" onClick={async () => {
        try { await desktop.clipboardSetText(diagnosticText(item)); setStatus('已复制脱敏诊断'); }
        catch { setStatus('无法写入剪贴板'); }
      }}><Copy size={16}/></button>
    </article>)}
    <footer><small role="status">{records.length ? status : '暂时没有记录'}</small>
      <button className="secondary" disabled={!records.length} onClick={() => { connectionLog.clear(); setStatus(''); }}>清空记录</button></footer>
  </Dialog>;
}
