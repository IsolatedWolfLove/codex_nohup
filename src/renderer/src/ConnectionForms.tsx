import { useState, type FormEvent } from 'react';
import { ArrowRight, Eye, EyeOff, FileCode2, KeyRound, Save, Terminal } from 'lucide-react';
import type { AuthMethod, ConnectInput, SSHKeyInfo } from '../../shared/contracts';
import { Dialog } from './TerminalTools';
import { desktop } from './desktop-api';
import { practiceChapter, practicing } from './guide/events';
import { usePracticeFields } from './guide/fields';
import { errorMessage } from './error-message';

interface FormProps { keys: SSHKeyInfo[]; close: () => void }

function KeyOptions({ keys }: Pick<FormProps, 'keys'>) {
  return keys.map(key => <option key={key.name} value={key.path}>
    {key.name}{key.isDefault && '（默认）'}{key.algorithm && ' · ' + key.algorithm}
  </option>);
}

function SecretField({ name, label, placeholder }: { name: string; label: string; placeholder?: string }) {
  const [shown, setShown] = useState(false);
  return <div className="secret-field">
    <label>{label}<input name={name} type={shown ? 'text' : 'password'} autoComplete="off"
      autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder={placeholder}/></label>
    <button type="button" className="icon" aria-label={(shown ? '隐藏' : '显示') + label} onClick={() => setShown(!shown)}>
      {shown ? <EyeOff size={16}/> : <Eye size={16}/>}
    </button>
  </div>;
}

function commandFrom(data: FormData) {
  const command = String(data.get('command') ?? '').trim();
  const key = data.get('key');
  return command && key && !/(?:^|\s)-i/.test(command) ? command + ' -i "' + key + '"' : command;
}

function CommandFields({ keys, busy }: Pick<FormProps, 'keys'> & { busy: boolean }) {
  const example = usePracticeFields();
  return <>
    <label>SSH 命令<span className="command-field"><Terminal size={17}/>
      <input name="command" required disabled={busy} spellCheck={false} autoComplete="off" autoCapitalize="none"
        defaultValue={example.command}
        autoCorrect="off" placeholder="ssh ubuntu@example.com -p 22"/>
    </span></label>
    <details>
      <summary>私钥与跳板机示例</summary>
      <p>用 <code>-i ~/.ssh/work</code> 指定私钥，用 <code>-J gateway,bastion</code> 指定跳板机。</p>
    </details>
    {keys.length > 0 && practiceChapter !== 1 && <label>{practiceChapter === 11 ? '示例密钥' : '使用本机密钥（可选）'}
      <select name="key" disabled={busy} defaultValue={example.key}>
      <option value="">自动尝试默认密钥或密码</option><KeyOptions keys={keys}/>
    </select></label>}
  </>;
}

export function QuickConnect({ keys, refreshKeys, busy, message, close, connect }: FormProps & {
  refreshKeys: () => Promise<SSHKeyInfo[]>; busy: boolean; message: string;
  connect: (input: ConnectInput) => Promise<void>;
}) {
  const [manual, setManual] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [method, setMethod] = useState<AuthMethod>('password');
  const [keyPath, setKeyPath] = useState('');
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || parsing) return;
    setError('');
    const data = new FormData(event.currentTarget);
    if (!manual) {
      setParsing(true);
      try {
        const input = await desktop.parseSSHCommand(commandFrom(data));
        await connect({ ...input, connectionId: crypto.randomUUID() });
      } catch (err) { setError(errorMessage(err)); }
      finally { setParsing(false); }
      return;
    }
    const host = String(data.get('host')).trim();
    const username = String(data.get('username')).trim();
    if (!host || !username) { setError('请填写主机地址和用户名。'); return; }
    void connect({
      connectionId: crypto.randomUUID(), host, port: Number(data.get('port')), username, authMethod: method,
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

  return <Dialog title="临时链接" busy={busy || parsing} close={close}>
    <form className="manual-form" onSubmit={submit} onChange={() => setError('')}>
      <div className="connect-mode" role="group" aria-label="连接方式">
        {['SSH 命令', '手动填写'].map((label, i) => <button type="button" key={label} disabled={busy || parsing || (practicing && i === 1)}
          aria-pressed={manual === (i === 1)} onClick={() => { setManual(i === 1); setError(''); }}>{label}</button>)}
      </div>
      <p>{practicing ? '请使用示例命令，不要输入真实凭据。' : '本次连接不会写入 SSH 配置。'}</p>
      <fieldset className="host-form" hidden={manual} disabled={manual || busy || parsing}>
        <CommandFields keys={keys} busy={busy || parsing}/>
      </fieldset>
      {!practicing && <fieldset hidden={!manual} disabled={!manual || busy || parsing}>
        <div className="row">
          <label>主机地址<input name="host" placeholder="server.example.com" required autoCapitalize="none" spellCheck={false}/></label>
          <label>端口<input name="port" required type="number" min="1" max="65535" defaultValue={22}/></label>
        </div>
        <label>用户名<input name="username" placeholder="ubuntu" autoCapitalize="none" required/></label>
        <label>认证方式<select value={method} onChange={e => setMethod(e.target.value as AuthMethod)}>
          <option value="password">密码</option><option value="auto">自动（密钥或密码）</option>
          <option value="privateKey">私钥</option><option value="agent">SSH Agent</option>
        </select></label>
        {method === 'password' && <SecretField name="password" label="密码" placeholder="留空则连接时询问"/>}
        {method === 'privateKey' && <>
          {keys.length > 0 && <label>本机密钥<select value={keys.some(k => k.path === keyPath) ? keyPath : ''}
            onChange={e => setKeyPath(e.target.value)}>
            <option value="">手动输入或从文件选择…</option><KeyOptions keys={keys}/>
          </select></label>}
          <label htmlFor="private-key">私钥文件</label><div className="file-field">
            <input id="private-key" value={keyPath} onChange={e => setKeyPath(e.target.value)} required placeholder="~/.ssh/id_ed25519"/>
            <button type="button" className="icon" aria-label="选择私钥文件" onClick={chooseKey}><KeyRound size={17}/></button>
          </div>
          <SecretField name="passphrase" label="私钥口令（可选）"/>
        </>}
      </fieldset>}
      {(error || message) && <p className="message" role="status">{error || message}</p>}
      <button className="primary" disabled={busy || parsing}>{busy || parsing ? '连接中…' : '连接'}<ArrowRight size={16}/></button>
    </form>
  </Dialog>;
}

export function AddHost({ keys, close, saved, disabled, onSaving }: {
  keys: SSHKeyInfo[]; close?: () => void; disabled?: boolean; onSaving?: (value: boolean) => void;
  saved: (alias: string, connect: boolean) => Promise<void>;
}) {
  const [saving, setSaving] = useState<'save' | 'connect'>();
  const example = usePracticeFields();
  const [error, setError] = useState('');
  const busy = disabled || !!saving;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const connect = practiceChapter !== 1 && !(submitter instanceof HTMLButtonElement && submitter.value === 'save');
    const data = new FormData(event.currentTarget);
    const alias = String(data.get('alias')).trim();
    const command = commandFrom(data);
    if (!command || !alias) { setError('请填写 SSH 命令和主机别名。'); return; }
    setError('');
    setSaving(connect ? 'connect' : 'save');
    onSaving?.(true);
    try {
      await desktop.addSSHHost(alias, command);
      await saved(alias, connect);
    } catch (err) { setError(errorMessage(err)); }
    finally { setSaving(undefined); onSaving?.(false); }
  }
  const form = <form className="host-form" onSubmit={submit} onChange={() => setError('')}>
    <CommandFields keys={keys} busy={busy}/>
    <label>主机别名<input name="alias" required disabled={busy} spellCheck={false} autoCapitalize="none"
      defaultValue={example.alias} placeholder="例如 work-server" autoCorrect="off"/></label>
    {error && <p className="message" role="alert">{error}</p>}
    <footer>
      <small>{practicing ? '仅保存到模拟环境' : <>保存至 <code>~/.ssh/config</code></>}</small>
      {practiceChapter !== 1 && <button type="submit" value="connect" className="primary" disabled={busy}>
        {saving === 'connect' ? '正在保存…' : '保存并连接'}<ArrowRight size={16}/>
      </button>}
      <button type="submit" value="save" className={practiceChapter === 1 ? 'primary' : 'secondary'} disabled={busy}>{saving === 'save' ? '正在保存…' : '仅保存'}</button>
    </footer>
  </form>;
  return close ? <Dialog title="添加 SSH 主机" busy={busy} close={close} className="add-host">{form}</Dialog> : form;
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
      await desktop.saveSSHConfig(draft, original);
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
