import { useState, type FormEvent } from 'react';
import { ArrowRight, FileCode2, KeyRound, Save, Terminal } from 'lucide-react';
import type { AuthMethod, ConnectInput, SSHKeyInfo } from '../../shared/contracts';
import { Dialog } from './TerminalTools';
import { desktop } from './desktop-api';
import { errorMessage } from './error-message';

interface FormProps { keys: SSHKeyInfo[]; close: () => void }

function KeyOptions({ keys }: Pick<FormProps, 'keys'>) {
  return keys.map(key => <option key={key.name} value={key.path}>
    {key.name}{key.isDefault && '（默认）'}{key.algorithm && ' · ' + key.algorithm}
  </option>);
}

export function QuickConnect({ keys, refreshKeys, busy, message, close, connect }: FormProps & {
  refreshKeys: () => Promise<SSHKeyInfo[]>; busy: boolean; message: string;
  connect: (input: ConnectInput) => Promise<void>;
}) {
  const [method, setMethod] = useState<AuthMethod>('password');
  const [keyPath, setKeyPath] = useState('');
  const [error, setError] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    const data = new FormData(event.currentTarget);
    void connect({
      connectionId: crypto.randomUUID(), host: String(data.get('host')).trim(), port: Number(data.get('port')),
      username: String(data.get('username')).trim(), authMethod: method,
      password: data.get('password')?.toString(), passphrase: data.get('passphrase')?.toString(),
      privateKeyPath: method === 'privateKey' ? keyPath : undefined,
    });
  }

  async function chooseKey() {
    try {
      const path = await desktop.choosePrivateKey();
      if (path) {
        setKeyPath(path);
        if (import.meta.env.MODE === 'android') await refreshKeys();
      }
    } catch (err) { setError(errorMessage(err)); }
  }

  return <Dialog title="快速连接" busy={busy} close={close}>
    <form className="manual-form" onSubmit={submit}>
      <div className="row">
        <label>主机地址<input name="host" placeholder="server.example.com" required autoCapitalize="none" spellCheck={false}/></label>
        <label>端口<input name="port" required type="number" min="1" max="65535" defaultValue={22}/></label>
      </div>
      <label>用户名<input name="username" placeholder="ubuntu" autoCapitalize="none" required/></label>
      <label>认证方式<select value={method} onChange={e => setMethod(e.target.value as AuthMethod)}>
        <option value="password">密码</option><option value="auto">自动（密钥或密码）</option>
        <option value="privateKey">私钥</option><option value="agent">SSH Agent</option>
      </select></label>
      {method === 'password' && <label>密码<input name="password" type="password" placeholder="留空则连接时询问"/></label>}
      {method === 'privateKey' && <>
        {keys.length > 0 && <label>本机密钥<select value={keys.some(k => k.path === keyPath) ? keyPath : ''}
          onChange={e => setKeyPath(e.target.value)}>
          <option value="">手动输入或从文件选择…</option><KeyOptions keys={keys}/>
        </select></label>}
        <label>私钥文件<div className="file-field">
          <input value={keyPath} onChange={e => setKeyPath(e.target.value)} required placeholder="~/.ssh/id_ed25519"/>
          <button type="button" className="icon" aria-label="选择私钥文件" onClick={chooseKey}><KeyRound size={17}/></button>
        </div></label>
        <label>私钥口令（可选）<input name="passphrase" type="password"/></label>
      </>}
      {(error || message) && <p className="message" role="status">{error || message}</p>}
      <button className="primary" disabled={busy}>{busy ? '连接中…' : '连接'}<ArrowRight size={16}/></button>
    </form>
  </Dialog>;
}

export function AddHost({ keys, close, saved }: FormProps & { saved: (alias: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const alias = String(data.get('alias')).trim();
    const key = data.get('key');
    let command = String(data.get('command')).trim();
    if (key && !/(?:^|\s)-i(?:\s|$)/.test(command)) command += ' -i "' + key + '"';
    setBusy(true);
    try { await desktop.addSSHHost(alias, command); }
    catch (err) { setError(errorMessage(err)); setBusy(false); return; }
    await saved(alias);
  }
  return <Dialog title="添加 SSH 主机" busy={busy} close={close} className="add-host">
    <form onSubmit={submit}>
      <label>SSH 命令<span className="command-field"><Terminal size={17}/>
        <input name="command" required disabled={busy} spellCheck={false} autoCapitalize="none" placeholder="ssh ubuntu@example.com -p 22"/>
      </span></label>
      <p>可用 -i 指定私钥，用 -J 指定跳板机。多个跳板机用逗号分隔，例如 <code>-J gateway,bastion</code>。</p>
      {keys.length > 0 && <label>使用本机密钥（可选）<select name="key" disabled={busy}>
        <option value="">自动尝试默认密钥或密码</option><KeyOptions keys={keys}/>
      </select></label>}
      <label>主机别名<input name="alias" required disabled={busy} placeholder="例如 工作服务器"/></label>
      <p>保存至 <code>~/.ssh/config</code> 后立即连接。</p>
      {error && <p className="message" role="alert">{error}</p>}
      <footer><button className="secondary" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="primary" disabled={busy}>{busy ? '正在保存…' : '保存并连接'}</button></footer>
    </form>
  </Dialog>;
}

export function ConfigEditor({ original, close, saved }: { original: string; close: () => void; saved: () => void }) {
  const [draft, setDraft] = useState(original);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [discard, setDiscard] = useState(false);
  const changed = draft !== original;

  async function save() {
    if (busy || !changed || discard) return;
    setBusy(true);
    try {
      await desktop.saveSSHConfig(draft);
      saved();
    } catch (err) { setError(errorMessage(err)); setBusy(false); }
  }

  const leave = () => changed ? setDiscard(true) : close();
  return <Dialog className="config-editor" title="SSH 配置" busy={busy} close={leave}>
    <div className="config-path"><FileCode2 size={16}/><code>~/.ssh/config</code>{changed && <span>未保存</span>}</div>
    <textarea autoFocus aria-label="SSH 配置文件" readOnly={busy} value={draft} onChange={e => setDraft(e.target.value)}
      onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); void save(); } }}
      spellCheck={false} autoCapitalize="none" autoCorrect="off" wrap="off"
      placeholder={'Include config.d/*\n\nHost my-server\n  HostName 192.168.1.10\n  User ubuntu\n  IdentityFile ~/.ssh/id_ed25519\n  ProxyJump gateway,bastion'}/>
    {error && <p className="message" role="alert">{error}</p>}
    <footer><small>仅编辑主配置，Include 引用的文件保持原样。</small>
      <button className="secondary" disabled={busy} onClick={leave}>取消</button>
      <button className="primary" disabled={busy || !changed} onClick={save}><Save size={15}/>保存配置</button></footer>
    {discard && <Dialog title="放弃未保存的修改？" close={() => setDiscard(false)}>
      <footer><button className="secondary" onClick={() => setDiscard(false)}>继续编辑</button>
        <button className="danger-action" onClick={close}>放弃修改</button></footer>
    </Dialog>}
  </Dialog>;
}
