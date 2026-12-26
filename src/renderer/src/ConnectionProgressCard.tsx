import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Cable, Check, ChevronDown, Fingerprint, KeyRound, Network, Server, ShieldCheck } from 'lucide-react';
import { connectionStage } from './connection-progress';
import type { PendingConnection } from './PendingConnections';

const icons = { prepare: KeyRound, dial: Cable, handshake: Network, verify: ShieldCheck, auth: Fingerprint, probe: Server };
const steps = { prepare: '准备', dial: '网络', handshake: '握手', verify: '握手', auth: '认证', probe: '环境' };

export function ConnectionProgressCard({ attempt }: { attempt: PendingConnection }) {
  const [shown, setShown] = useState(false);
  const [atTop, setAtTop] = useState(false);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    // Skip the popup for fast connections. Only native events advance the steps.
    const timer = window.setTimeout(() => setShown(true), 180);
    return () => window.clearTimeout(timer);
  }, []);
  useLayoutEffect(() => {
    if (!shown || !card.current) return;
    // Pick a corner once so progress events cannot move the card under a tap.
    const target = document.getElementById('cancel-' + attempt.id)?.getBoundingClientRect();
    const box = card.current.getBoundingClientRect();
    if (target && target.right > box.left && target.bottom > box.top - 12 && target.top < box.bottom) {
      setAtTop(true);
    }
  }, [shown, attempt.id]);
  if (!shown) return null;
  const { progress } = attempt;
  const phase = progress?.phase ?? 'prepare';
  const Icon = icons[phase];
  const stages = ['准备', ...(progress?.jumps ? ['跳板'] : []), '网络', '握手', '认证', '环境'];
  const active = stages.indexOf(progress?.hop ? '跳板' : steps[phase]);
  return <div className="connection-progress-space">
    <section ref={card} className={'connection-progress' + (atTop ? ' at-top' : '')} aria-label="连接进度">
      <header>
        <span className="connection-beacon"><Icon key={phase} size={21}/></span>
        <div role="status" aria-atomic="true">
          <strong title={attempt.label}>{attempt.label}</strong>
          <span key={phase}>{connectionStage(progress)}</span>
        </div>
        <button className="icon" aria-label="收起连接进度" title="收起，继续后台连接" onClick={() => setShown(false)}>
          <ChevronDown size={18}/>
        </button>
      </header>
      <ol>{stages.map((step, index) => <li key={step} aria-current={index === active ? 'step' : undefined}
        className={index < active ? 'complete' : undefined}>
        <i/>{index < active && <Check size={12}/>}{step}
      </li>)}</ol>
    </section>
  </div>;
}
