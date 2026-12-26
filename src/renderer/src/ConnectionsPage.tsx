import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ConnectInput, SSHHost, SSHKeyInfo } from '../../shared/contracts';
import { ConnectionCenter } from './ConnectionCenter';
import { AddHost, ConfigEditor, QuickConnect } from './ConnectionForms';
import { KeyManager } from './KeyManager';
import { desktop } from './desktop-api';
import { errorMessage } from './error-message';
import type { ConnectionOutcome, PendingConnection } from './PendingConnections';
import type { StudioPage } from './WorkspaceStudio';

interface Props {
  logs?: () => void;
  openStudio?: (page: StudioPage) => void;
  busy?: boolean;
  pending?: PendingConnection[];
  outcome?: ConnectionOutcome;
  onBrowse?: () => void;
  message: string;
  version: string;
  connectedAliases: Set<string>;
  actions: ReactNode;
  report: (message: string) => void;
  onBack?: () => void;
  onLocal: () => void;
  connect: (input: ConnectInput) => Promise<void>;
}

const isAndroid = import.meta.env.MODE === 'android';

export function ConnectionsPage({ busy = false, pending, outcome, openStudio, logs, onBrowse, message, version, connectedAliases, actions, report, onBack, onLocal, connect }: Props) {
  const [hosts, setHosts] = useState<SSHHost[]>([]);
  const [keys, setKeys] = useState<SSHKeyInfo[]>([]);
  const [dialog, setDialog] = useState<'manual' | 'add' | 'keys' | 'config'>();
  const [savedAlias, setSavedAlias] = useState('');
  const [config, setConfig] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [configError, setConfigError] = useState('');
  const hostRequest = useRef(0);

  const loadKeys = useCallback(async () => {
    try {
      const result = await desktop.listSSHKeys();
      setKeys(result);
      return result;
    } catch (error) { report(errorMessage(error)); return []; }
  }, [report]);

  const loadHosts = useCallback(async () => {
    const id = ++hostRequest.current;
    setLoading(true);
    setConfigError('');
    try {
      const result = await desktop.listSSHHosts();
      if (hostRequest.current === id) setHosts(result);
    } catch (error) {
      if (hostRequest.current !== id) return;
      setHosts([]);
      setConfigError(errorMessage(error, import.meta.env.DEV ? '' : '请检查主配置和 Include 引用的文件。'));
    } finally {
      if (hostRequest.current === id) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHosts();
    if (isAndroid) void loadKeys();
  }, [loadHosts, loadKeys]);

  const savedHost = (alias: string) => connect({
    connectionId: crypto.randomUUID(), alias, host: alias, port: 22, username: '', authMethod: 'auto',
  });

  async function afterSave(alias: string, open: boolean) {
    setDialog(undefined);
    // Reset any search or pin filter that would hide the new host.
    setSavedAlias(alias);
    if (open) void savedHost(alias);
    else report(`已保存主机 ${alias}`);
    await loadHosts();
  }

  async function editConfig() {
    onBrowse?.();
    try { setConfig(await desktop.getSSHConfig()); setDialog('config'); }
    catch (error) { report(errorMessage(error)); }
  }

  function close() {
    setDialog(undefined);
    report('');
  }

  return <main className={`login-shell ${onBack ? 'connection-overlay' : ''}`}>
    <ConnectionCenter key={savedAlias} hosts={hosts} busy={busy || saving} loading={loading} message={dialog === 'manual' ? '' : message}
      openStudio={openStudio} logs={logs}
      pending={pending} outcome={outcome} connectedAliases={connectedAliases}
      firstHostForm={<AddHost keys={keys} disabled={busy} onSaving={setSaving} saved={afterSave}/>}
      configError={configError} onReload={loadHosts}
      version={version} updateButton={actions} onBack={onBack} onLocal={onLocal}
      onManual={() => { onBrowse?.(); report(''); setDialog('manual'); }} onHost={savedHost}
      onKeys={isAndroid ? () => { onBrowse?.(); setDialog('keys'); } : undefined} onEdit={editConfig}
      onAdd={() => { onBrowse?.(); setDialog('add'); }}/>
    {dialog === 'manual' && <QuickConnect busy={busy} message={message} close={close}
      connect={input => { setDialog(undefined); return connect(input); }} keys={keys} refreshKeys={loadKeys}/>}
    {dialog === 'add' && <AddHost keys={keys} close={close} saved={afterSave}/>}
    {dialog === 'keys' && <KeyManager sshKeys={keys} loadKeys={loadKeys} close={close}/>}
    {dialog === 'config' && <ConfigEditor original={config} close={close} saved={() => {
      setDialog(undefined);
      report('SSH 配置已保存');
      void loadHosts();
    }}/>}
  </main>;
}
