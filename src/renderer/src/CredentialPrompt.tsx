import { useEffect, useState } from 'react';
import type { CredentialRequest } from '../../shared/contracts';
import { desktop } from './desktop-api';
import { Dialog } from './TerminalTools';

export function CredentialPrompt({ report, suspended }: { report: (message: string) => void; suspended?: boolean }) {
  const [requests, setRequests] = useState<CredentialRequest[]>([]);
  const request = requests[0];

  useEffect(() => {
    const offCredential = desktop.onCredentialRequest(item => setRequests(current => [...current, item]));
    const offCancel = desktop.onCredentialCancel(id => {
      setRequests(current => current.filter(item => item.id !== id));
    });
    const offUrl = desktop.onAuthUrl(() => report('已在浏览器打开认证页面，完成授权后会自动继续连接…'));
    return () => { offCredential(); offCancel(); offUrl(); };
  }, [report]);

  if (suspended || !request) return null;
  const hostKey = request.kind === 'hostkey';
  const title = hostKey ? '首次连接服务器' : request.kind === 'passphrase' ? 'SSH 私钥口令' : 'SSH 认证';

  function answer(cancelled: boolean, value = '') {
    void desktop.submitCredential(request.id, value, cancelled);
    setRequests(current => current.filter(item => item.id !== request.id));
  }

  // Remount the form for every prompt. A timeout on one server must not
  // carry its partly entered password into the next server's dialog.
  return <Dialog key={request.id} title={title} close={() => answer(true)}>
    <form className="auth-form" onSubmit={event => {
      event.preventDefault();
      const value = new FormData(event.currentTarget).get('credential');
      answer(false, value?.toString());
    }}>
      <p>{request.prompt}</p>
      {!hostKey && <input name="credential" aria-label={title} autoFocus autoComplete="off"
        type={request.secret ? 'password' : 'text'}/>}
      <footer>
        <button type="button" className="secondary" onClick={() => answer(true)}>取消</button>
        <button className="primary">{hostKey ? '信任并连接' : '确认'}</button>
      </footer>
    </form>
  </Dialog>;
}
