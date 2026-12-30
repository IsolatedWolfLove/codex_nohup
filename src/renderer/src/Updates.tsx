import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, RefreshCw } from 'lucide-react';
import { desktop } from './desktop-api';
import { errorMessage } from './error-message';
import type { UpdateInfo } from '../../shared/contracts';
import { Dialog } from './TerminalTools';

const preference = 'nohop.update.auto';
const interval = 6 * 60 * 60 * 1000;

export function useUpdates(onReturn: () => void, suspended = false) {
  const [packageName, setPackageName] = useState('');
  const [version, setVersion] = useState('');
  const [release, setRelease] = useState<UpdateInfo>();
  const [checked, setChecked] = useState<Date>();
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');
  const [download, setDownload] = useState('');
  const [auto, setAuto] = useState(() => {
    try { return localStorage.getItem(preference) !== 'off'; } catch { return true; }
  });
  const selectedPackage = release?.packages.find(p => p.name === packageName) ?? release?.packages[0];
  const inFlight = useRef(false);
  const attempted = useRef(false);
  const check = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    attempted.current = true;
    setBusy(true); setError(''); setDownload('');
    try {
      const result = await desktop.checkForUpdate();
      setRelease(result); setChecked(new Date());
    } catch (e) { setRelease(undefined); setError(errorMessage(e)); }
    finally { setBusy(false); inFlight.current = false; }
  }, []);
  useEffect(() => { void desktop.appVersion().then(setVersion).catch(() => setVersion('')); }, []);
  useEffect(() => {
    if (!auto || suspended) return;
    const initial = setTimeout(() => { if (!attempted.current) void check(); }, 1800);
    const timer = setInterval(check, interval);
    return () => { clearTimeout(initial); clearInterval(timer); };
  }, [auto, check, suspended]);
  const open = () => {
    setVisible(true); setDownload('');
    if (!release?.available || error) void check();
  };
  const close = () => { setVisible(false); onReturn(); };
  const launch = async (name = '') => {
    setDownload('');
    try {
      await desktop.openUpdate(release?.tag ?? '', name);
      if (name) setDownload('已请求浏览器下载，请在下载完成后打开安装包。');
    } catch (e) { setDownload('无法打开浏览器 · ' + errorMessage(e)); }
  };
  const button = <button type="button" className={'update-button' + (release?.available ? ' available' : '')}
    title={version ? '当前版本 v' + version : '版本与更新'} onClick={open}>
    {busy ? <RefreshCw size={14} className="spin"/> : <Download size={14}/>}
    {release?.available ? '更新 ' + release.tag : '检查更新'}
  </button>;
  const dialog = visible && <Dialog title="版本与更新" close={close}>
    <section className="updates">
      <div className="version-line"><strong>Nohop Codex {version && 'v' + version}</strong>
        <button className="secondary" onClick={check} disabled={busy}><RefreshCw size={14} className={busy ? 'spin' : ''}/>{busy ? '检查中' : '重新检查'}</button>
      </div>
      <div role="status">
        {error && <p className="message">{error}</p>}
        {release?.available ? <>
          <h3>发现新版本 {release.tag}</h3>
          {release.notes && <pre>{release.notes}</pre>}
          {selectedPackage ? <>
            <label>更新包<select value={selectedPackage.name}
              onChange={e => setPackageName(e.target.value)}>
              {release.packages.map(pkg => <option value={pkg.name} key={pkg.name}>{pkg.label}</option>)}
            </select></label>
            <button className="primary download-update" disabled={busy} onClick={() => void launch(selectedPackage.name)}>
              <Download size={16}/>下载更新 {release.tag}</button>
            <p>使用系统浏览器下载，安装前请保存工作。</p>
          </> : <p>没有匹配当前系统和架构的安装包，请查看发布页。</p>}
        </> : release && !busy && !error && <p>已是最新版本，当前正式版为 {release.tag}。</p>}
        {download && <p className="message">{download}</p>}
      </div>
      <label className="auto-check"><input type="checkbox" checked={auto} onChange={event => {
        const enabled = event.target.checked;
        setAuto(enabled);
        try { localStorage.setItem(preference, enabled ? 'on' : 'off'); } catch { setError('偏好仅在本次运行中生效'); }
      }}/>启动时及每 6 小时检查正式版更新</label>
      <footer><small>{checked && '上次成功检查 ' + checked.toLocaleTimeString()}</small>
        <button className="secondary" onClick={() => void launch()}>GitHub 发布页<ExternalLink size={14}/></button></footer>
    </section>
  </Dialog>;
  return { button, dialog, version };
}
