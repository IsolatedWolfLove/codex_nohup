import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { HostReachability, ConnectInput, SSHHost, SSHKeyInfo } from '../../shared/contracts';
import { ConnectionCenter } from './ConnectionCenter';
import { AddHost, ConfigEditor, QuickConnect } from './ConnectionForms';
import { KeyManager } from './KeyManager';
import { desktop } from './desktop-api';
import { guideAction, mobile as isAndroid } from './guide/events';
import { errorMessage } from './error-message';
import type { ConnectionOutcome, PendingConnection } from './PendingConnections';
import type { StudioPage } from './WorkspaceStudio';

interface Props {
  onGuide?: () => void;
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

export function ConnectionsPage({ busy = false, pending, outcome, openStudio, logs, onBrowse, message, version, connectedAliases, actions, report, onBack, onLocal, connect, onGuide }: Props) {
  const [hosts, setHosts] = useState<SSHHost[]>([]);
  const [reachability, setReachability] = useState(new Map<string, HostReachability>());
  const [checking, setChecking] = useState(false);
  const live = useRef({ connectedAliases, pending });
  live.current = { connectedAliases, pending };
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

  useEffect(() => {
    let generation = 0;
    let started = 0;
    let completed = false;
    async function check() {
      const id = ++generation;
      if (!hosts.length || loading || document.hidden) return;
      started = Date.now();
      completed = false;
      const { connectedAliases, pending } = live.current;
      const aliases = hosts.map(h => h.alias).filter(alias => !connectedAliases.has(alias.toLowerCase())
        && !pending?.some(p => p.key === 'ssh:' + alias.toLowerCase()));
      setChecking(aliases.length > 0);
      const results = new Map<string, HostReachability>();
      try {
        for (let i = 0; i < aliases.length; i += 6) {
          const batch = await desktop.checkSSHHosts(aliases.slice(i, i + 6));
          if (id !== generation) return;
          for (const [alias, status] of Object.entries(batch)) results.set(alias, status);
          setReachability(new Map(results));
        }
      } catch {
        // A bridge/config error is not evidence that a server is offline.
        if (id === generation) setReachability(results);
      } finally { if (id === generation) { completed = true; setChecking(false); } }
    }
    const visible = () => {
      if (document.hidden) { generation++; setChecking(false); }
      else if (!completed || Date.now() - started > 15000) void check();
    };
    setReachability(new Map());
    setChecking(false);
    void check();
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', visible);
    return () => {
      generation++;
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [hosts, loading]);

  const savedHost = (alias: string) => connect({
    connectionId: crypto.randomUUID(), alias, host: alias, port: 22, username: '', authMethod: 'auto',
  });

  async function afterSave(alias: string, open: boolean) {
    guideAction('host-saved');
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
      onGuide={onGuide} openStudio={openStudio} logs={logs} reachability={reachability} checking={checking}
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
