import { connectionLog } from './diagnostics';
import { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { ConnectInput, ConnectionProgress } from '../../shared/contracts';
import { connectionStage, isNextStage } from './connection-progress';
import { desktop } from './desktop-api';
import { errorMessage } from './error-message';
import { serverKey } from './workspace';

export interface PendingConnection {
  key: string;
  id: string;
  label: string;
  progress?: ConnectionProgress;
  cancel: () => void;
}

export interface ConnectionOutcome { label: string; success: boolean }

export function usePendingConnections(report: (message: string) => void) {
  const running = useRef(new Map<string, PendingConnection>());
  const [pending, setPending] = useState<PendingConnection[]>([]);
  const [outcome, setOutcome] = useState<ConnectionOutcome>();
  useEffect(() => {
    if (!outcome) return;
    const timer = window.setTimeout(() => setOutcome(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [outcome]);
  const foreground = useRef<string | undefined>(undefined);
  const stayHere = () => { foreground.current = undefined; };
  function disconnect(id: string) {
    void desktop.disconnect(id).catch(error => report(errorMessage(error)));
  }
  useEffect(() => {
    const attempts = running.current;
    const unsubscribe = desktop.onConnectionProgress(progress => {
      const attempt = [...attempts.values()].find(item => item.id === progress.connectionId);
      if (!attempt || !isNextStage(attempt.progress, progress)) return;
      attempt.progress = progress;
      setPending(items => items.map(item => item.id === progress.connectionId ? { ...item, progress } : item));
    });
    return () => {
      unsubscribe();
      for (const attempt of attempts.values()) disconnect(attempt.id);
      attempts.clear();
    };
  }, []);

  function remove(attempt: PendingConnection) {
    running.current.delete(attempt.key);
    if (foreground.current === attempt.id) stayHere();
    setPending(items => items.filter(item => item.id !== attempt.id));
  }
  function cancel(attempt: PendingConnection) {
    if (running.current.get(attempt.key) !== attempt) return;
    remove(attempt);
    disconnect(attempt.id);
  }

  async function start(input: ConnectInput) {
    const key = serverKey(input);
    if (running.current.has(key)) return;
    const attempt: PendingConnection = {
      key, id: input.connectionId, label: input.alias || input.host, cancel: () => cancel(attempt),
    };
    running.current.set(key, attempt);
    foreground.current = attempt.id;
    setOutcome(undefined);
    setPending(items => [...items, { ...attempt }]);
    report('');
    const current = () => running.current.get(key) === attempt;
    try {
      const info = { ...await desktop.connect(input) };
      // Native connection completion can race a cancel or a new attempt at the same host.
      if (!current()) { disconnect(attempt.id); return; }
      connectionLog.record(input, '已连接');
      setOutcome({ label: attempt.label, success: true });
      return { info, select: foreground.current === attempt.id };
    } catch (error) {
      if (current()) {
        connectionLog.record(input, connectionStage(attempt.progress), errorMessage(error));
        setOutcome({ label: attempt.label, success: false });
        // A background failure gets a brief island notification. It must
        // not replace the status of another, already connected workspace.
        if (foreground.current === attempt.id) report(attempt.label + ' · ' + errorMessage(error));
      }
    } finally {
      if (current()) remove(attempt);
    }
  }

  return { start, stayHere, pending, outcome };
}

export function PendingConnections({ items }: { items: PendingConnection[] }) {
  if (!items.length) return null;
  return <div className="pending-connections" aria-live="polite">
    {items.map(attempt => <div key={attempt.id}>
      <LoaderCircle className="spin" size={16}/>
      <span title={attempt.label}>{attempt.progress ? connectionStage(attempt.progress) : '正在连接'} {attempt.label}</span>
      <button aria-label={'取消连接 ' + attempt.label} onClick={attempt.cancel}>取消</button>
    </div>)}
  </div>;
}
