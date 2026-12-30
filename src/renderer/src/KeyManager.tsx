import { useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import type { SSHKeyInfo } from '../../shared/contracts';
import { desktop } from './desktop-api';
import { errorMessage } from './error-message';
import { Dialog } from './TerminalTools';
import { practicing } from './guide/events';

export function KeyManager({ sshKeys, loadKeys, close }: {
  sshKeys: SSHKeyInfo[]; loadKeys: () => Promise<SSHKeyInfo[]>; close: () => void;
}) {
  const editable = (import.meta.env.MODE === 'android' || import.meta.env.DEV) && !practicing;
  const [removing, setRemoving] = useState<SSHKeyInfo>();
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyNotice, setKeyNotice] = useState('');
  const [genKeyName, setGenKeyName] = useState(() => sshKeys.some(k => k.name === 'id_ed25519') ? 'nohop_ed25519' : 'id_ed25519');
  const [genKeyPassphrase, setGenKeyPassphrase] = useState('');
  const [importKeyName, setImportKeyName] = useState('');
  const [importKeyContent, setImportKeyContent] = useState('');
  const [importKeyPassphrase, setImportKeyPassphrase] = useState('');
  async function generateKey(event: React.FormEvent) {
    event.preventDefault();
    if (keyBusy) return;
    setKeyBusy(true); setKeyNotice('');
    try {
      const created = await desktop.generateSSHKey(genKeyName.trim() || 'id_ed25519', genKeyPassphrase, 'nohop-codex');
      setGenKeyPassphrase('');
      const keys = await loadKeys();
      setGenKeyName(keys.some(k => k.name === 'id_ed25519') ? 'nohop_ed25519' : 'id_ed25519');
      setKeyNotice(`已生成密钥 ${created.name}；点击「复制公钥」贴到服务器 ~/.ssh/authorized_keys 即可连接。`);
    } catch (error) { setKeyNotice(errorMessage(error)); }
    finally { setKeyBusy(false); }
  }

  async function importKey(event: React.FormEvent) {
    event.preventDefault();
    if (keyBusy) return;
    setKeyBusy(true); setKeyNotice('');
    try {
      const saved = await desktop.importSSHKey(importKeyName.trim(), importKeyContent, importKeyPassphrase);
      setImportKeyName(''); setImportKeyContent(''); setImportKeyPassphrase('');
      await loadKeys();
      setKeyNotice(`已保存本机私钥 ${saved.name}（${saved.path}）。`);
    } catch (error) { setKeyNotice(errorMessage(error)); }
    finally { setKeyBusy(false); }
  }

  async function importKeyFromFile() {
    if (keyBusy) return;
    setKeyBusy(true); setKeyNotice('');
    try {
      const imported = await desktop.choosePrivateKey();
      if (imported) {
        await loadKeys();
        setKeyNotice(`已导入私钥：${imported}`);
      }
    } catch (error) { setKeyNotice(errorMessage(error)); }
    finally { setKeyBusy(false); }
  }

  async function copyPublicKey(key: SSHKeyInfo) {
    if (!key.publicKey) { setKeyNotice(`密钥 ${key.name} 缺少公钥信息`); return; }
    try {
      await desktop.clipboardSetText(key.publicKey);
      setKeyNotice(`已复制 ${key.name} 的公钥，请添加到服务器 ~/.ssh/authorized_keys。`);
    } catch (error) { setKeyNotice(errorMessage(error)); }
  }

  async function removeKey(name: string) {
    if (keyBusy) return;
    setKeyBusy(true); setKeyNotice('');
    try {
      await desktop.deleteSSHKey(name);
      await loadKeys();
      setKeyNotice(`已删除本机密钥 ${name}`);
    } catch (error) { setKeyNotice(errorMessage(error)); }
    finally { setRemoving(undefined); setKeyBusy(false); }
  }

  return <div className="modal-backdrop"><section className="credential-modal key-manager-modal" aria-label="本机 SSH 密钥管理">
      <div className="key-manager-header">
        <div><h3>本机 SSH 密钥</h3><small>{editable ? '密钥保存在应用私有目录，安卓无需手写 ~/.ssh 文件即可连接。' : '此处仅展示示例密钥。练习不会读取设备上的私钥。'}</small></div>
        <button type="button" onClick={close} disabled={keyBusy}>关闭</button>
      </div>
      {keyNotice && <p className="message" role="status">{keyNotice}</p>}
      <div className="key-list">
        {sshKeys.map(key => <div className="key-item" key={key.name}>
          <div className="key-item-top">
            <div>
              <strong>{key.name}</strong>
              <span className="key-meta">{key.algorithm || 'KEY'}{key.isDefault ? ' · 默认自动连接' : ''}{key.encrypted ? ' · 已设口令' : ''}</span>
            </div>
            {editable && <div className="key-item-actions">
              {key.publicKey && <button type="button" disabled={keyBusy} onClick={() => void copyPublicKey(key)}><Copy size={14} />复制公钥</button>}
              <button type="button" className="danger" disabled={keyBusy} aria-label={`删除密钥 ${key.name}`} onClick={() => setRemoving(key)}><Trash2 size={14} /></button>
            </div>}
          </div>
          {key.fingerprint && <small className="key-fingerprint">{key.fingerprint}</small>}
          {key.publicKey && <input className="key-public-preview" readOnly value={key.publicKey} aria-label={`${key.name} 公钥`} onFocus={(e) => e.currentTarget.select()} />}
        </div>)}
        {editable && sshKeys.length === 0 && <p className="empty">还没有保存的本机密钥，可在下方一键生成或粘贴导入。</p>}
      </div>
      {editable && <>
      <form className="key-section" onSubmit={generateKey}>
        <h4>一键生成 Ed25519 密钥</h4>
        <div className="key-form-row">
          <label>密钥名称<input required disabled={keyBusy} value={genKeyName} onChange={(e) => setGenKeyName(e.target.value)} placeholder="id_ed25519" /></label>
          <label>口令（可选）<input type="password" disabled={keyBusy} value={genKeyPassphrase} onChange={(e) => setGenKeyPassphrase(e.target.value)} placeholder="留空则免口令" /></label>
        </div>
        <button className="primary" disabled={keyBusy}>{keyBusy ? '处理中…' : '生成并保存密钥'}</button>
      </form>
      <form className="key-section" onSubmit={importKey}>
        <div className="key-import-title">
          <h4>粘贴或导入现有私钥</h4>
          <button type="button" disabled={keyBusy} onClick={() => void importKeyFromFile()}>从文件导入…</button>
        </div>
        <div className="key-form-row">
          <label>保存名称<input required disabled={keyBusy} value={importKeyName} onChange={(e) => setImportKeyName(e.target.value)} placeholder="例如：id_ed25519 或 work_key" /></label>
          <label>口令（如有加密可填，用于校验）<input type="password" disabled={keyBusy} value={importKeyPassphrase} onChange={(e) => setImportKeyPassphrase(e.target.value)} placeholder="可选" /></label>
        </div>
        <label>私钥内容<textarea rows={4} required disabled={keyBusy} value={importKeyContent} onChange={(e) => setImportKeyContent(e.target.value)} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;...&#10;-----END OPENSSH PRIVATE KEY-----" /></label>
        <button className="secondary" type="submit" disabled={keyBusy}>保存粘贴的私钥</button>
      </form>
      {removing && <Dialog title="删除本机密钥？" busy={keyBusy} close={() => setRemoving(undefined)}>
        <p>{removing.name}<br/>{removing.fingerprint}</p>
        <p>私钥和公钥将从此设备删除。如果没有备份，你可能无法再次登录使用这把密钥的服务器。</p>
        <footer>
          <button className="secondary" disabled={keyBusy} onClick={() => setRemoving(undefined)}>取消</button>
          <button className="danger-action" disabled={keyBusy} onClick={() => void removeKey(removing.name)}>确认删除</button>
        </footer>
      </Dialog>}
      </>}
    </section></div>;
}
