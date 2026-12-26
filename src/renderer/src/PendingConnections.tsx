import { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { ConnectInput } from '../../shared/contracts';
import { desktop } from './desktop-api';
import { errorMessage } from './error-message';
import { serverKey } from './workspace';

interface Attempt {
  key: string;
  id: string;
  label: string;
}

export function usePendingConnections(report: (message: string) => void) {
  const running = useRef(new Map<string, Attempt>());
  const [pending, setPending] = useState<Attempt[]>([]);
  const foreground = useRef<string | undefined>(undefined);
  const stayHere = () => { foreground.current = undefined; };
  function disconnect(id: string) {
    void desktop.disconnect(id).catch(error => report(errorMessage(error)));
  }
  useEffect(() => {
    const attempts = running.current;
    return () => {
      for (const attempt of attempts.values()) disconnect(attempt.id);
      attempts.clear();
    };
  }, []);

  function remove(attempt: Attempt) {
    running.current.delete(attempt.key);
    if (foreground.current === attempt.id) stayHere();
    setPending([...running.current.values()]);
  }
  function cancel(attempt: Attempt) {
    if (running.current.get(attempt.key) !== attempt) return;
    remove(attempt);
    disconnect(attempt.id);
  }

  async function start(input: ConnectInput) {
    const key = serverKey(input);
    if (running.current.has(key)) return;
    const attempt = { key, id: input.connectionId, label: input.alias || input.host };
    running.current.set(key, attempt);
    foreground.current = attempt.id;
    setPending([...running.current.values()]);
    report('');
    const current = () => running.current.get(key) === attempt;
    try {
      const info = { ...await desktop.connect(input) };
      // Native connection completion can race a cancel or a new attempt at the same host.
      if (!current()) { disconnect(attempt.id); return; }
      return { info, select: foreground.current === attempt.id };
    } catch (error) {
      if (current()) report(attempt.label + ' · ' + errorMessage(error));
    } finally {
      if (current()) remove(attempt);
    }
  }

  const progress = pending.length > 0 && <div className="pending-connections" aria-live="polite">
    {pending.map(attempt => <div key={attempt.id}>
      <LoaderCircle className="spin" size={16}/>
      <span title={attempt.label}>正在连接 {attempt.label}</span>
      <button aria-label={'取消连接 ' + attempt.label} onClick={() => cancel(attempt)}>取消</button>
    </div>)}
  </div>;
  return { start, stayHere, progress, pendingKeys: new Set(pending.map(item => item.key)) };
}
