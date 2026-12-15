import { useLatency } from './latency';

export function Latency({ id }: { id: string }) {
  const ms = useLatency(id);
  return <b className={'latency ' + (!ms ? '' : ms < 100 ? 'fast' : ms < 250 ? 'moderate' : 'slow')}
    title="SSH 保活往返延迟，约每 10 秒测量一次">{ms ? ms + ' ms' : '测量中'}</b>;
}
