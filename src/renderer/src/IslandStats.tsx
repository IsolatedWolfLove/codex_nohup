import { useEffect, useState } from 'react';
import type { ResourceSample } from '../../shared/contracts';
import { desktop } from './desktop-api';
import { bytes } from './DownloadStatus';
import { pollResources } from './resource-poll';

export function IslandStats({ id }: { id: string }) {
  const [data, setData] = useState<ResourceSample>();
  const [failed, fail] = useState(false);
  useEffect(() => pollResources(id, desktop, setData, () => fail(true)), [id]);
  if (failed || !data?.network || !data.gpus) return <div className="island-metrics">{failed ? '采样不可用，可打开资源监控查看详情' : '正在采样…'}</div>;
  const speed = (dir: 'rx' | 'tx') => data.network.some(net => net[dir] != null)
    ? bytes(data.network.reduce((sum, net) => sum + (net[dir] ?? 0), 0)) + '/s' : '—';
  const gpu = data.gpus.flatMap(g => g.utilization == null ? [] : [g.utilization]);
  const meters = [['CPU', data.cpu], ['内存', data.memory ? (1 - data.available / data.memory) * 100 : null],
    ['GPU', gpu.length ? Math.max(...gpu) : null]] as const;
  return <div className="island-metrics">
    {meters.map(([name, value]) => <span key={name}>{name}<b>{value == null ? '—' : Math.round(value) + '%'}</b>
      <progress aria-label={name} value={value ?? 0} max={100}/></span>)}
    <small>↑ {speed('tx')}　↓ {speed('rx')}</small>
  </div>;
}
