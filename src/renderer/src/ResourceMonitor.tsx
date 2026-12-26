import './resources.css';
import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Cpu, HardDrive, MemoryStick, Network, RefreshCw, SquareActivity } from 'lucide-react';
import type { ResourceSample } from '../../shared/contracts';
import { desktop } from './desktop-api';
import { bytes } from './DownloadStatus';
import { Dialog } from './TerminalTools';
import { pollResources } from './resource-poll';

const speed = (value: number | null) => value === null ? '—' : bytes(value) + '/s';
const capacity = (value: number) => bytes(value).replace(/\.0+ /, ' ');
const percent = (value: number | null) => value === null ? '采样中' : value.toFixed(1) + '%';
const used = (total: number, free: number) => Math.max(0, total - free);
const memoryUsage = (s: ResourceSample) => 100 * used(s.memory, s.available) / s.memory;

function Meter({ label, value, detail }: { label: string; value: number | null; detail?: string }) {
  return <div className="resource-meter">
    <div><strong>{label}</strong>{detail && <small>{detail}</small>}<b>{value === null ? '—' : percent(value)}</b></div>
    <progress aria-label={label} max={100} value={value ?? 0} className={value !== null && value >= 90 ? 'high' : ''}/>
  </div>;
}

function Graph({ values }: { values: (number | null)[] }) {
  const history = values.filter(v => v !== null);
  const points = history.map((n, i) => {
    const x = history.length === 1 ? 234 : 2 + 232 * i / (history.length - 1);
    return { x, y: 41 - Math.min(100, Math.max(0, n)) * .39 };
  });
  const last = points.at(-1);
  return <svg aria-hidden="true" className="resource-history" viewBox="0 0 236 44" preserveAspectRatio="none">
    <path d="M0 3H236M0 22H236M0 41H236" stroke="var(--line)" strokeDasharray="3 3"/>
    <polyline fill="none" vectorEffect="non-scaling-stroke" strokeWidth={2} strokeLinejoin="round" stroke="currentColor" points={points.map(p => p.x + ',' + p.y).join(' ')}/>
    {last && <circle cx={last.x} cy={last.y} r={2} fill="currentColor"/>}
  </svg>;
}

function uptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  return (days ? days + ' 天 ' : '') + Math.floor(seconds / 3600) % 24 + ' 小时 ' + Math.floor(seconds / 60) % 60 + ' 分';
}

export function ResourcePanel({ samples }: { samples: ResourceSample[] }) {
  const sample = samples.at(-1)!;
  return <div className="resource-grid">
    <section className="resource-cpu">
      <h3><Cpu size={16}/>CPU · {sample.cores} 核<b>{percent(sample.cpu)}</b></h3>
      <Graph values={samples.map(s => s.cpu)}/>
      {sample.load.length > 0 && <small>平均负载（1 / 5 / 15 分） {sample.load.map(v => v.toFixed(2)).join(' · ')}</small>}
    </section>
    <section className="resource-memory">
      <h3><MemoryStick size={16}/>内存<b>{percent(memoryUsage(sample))}</b></h3>
      <Graph values={samples.map(memoryUsage)}/>
      <small>已用 {capacity(used(sample.memory, sample.available))} / {capacity(sample.memory)}</small>
      {sample.swap > 0 && <small>交换区 {capacity(used(sample.swap, sample.swapFree))} / {capacity(sample.swap)}</small>}
    </section>
    <section className="resource-wide">
      <h3><SquareActivity size={16}/>GPU</h3>
      {sample.gpus.length ? sample.gpus.map((gpu, index) => <div className="resource-gpu" key={index}>
        <div><strong>#{index} · {gpu.name}</strong>
          <small>{[gpu.temperature != null && gpu.temperature + ' °C', gpu.power != null && gpu.power.toFixed(1) + ' W'].filter(Boolean).join(' · ')}</small>
        </div>
        <Meter label="使用率" value={gpu.utilization}/>
        {gpu.total > 0 && <Meter label="显存" value={100 * gpu.used / gpu.total} detail={capacity(gpu.used) + ' / ' + capacity(gpu.total)}/>}
      </div>) : <small>未检测到可读取的 GPU</small>}
    </section>
    <section className="resource-wide">
      <h3><HardDrive size={16}/>磁盘</h3>
      {(sample.read !== null || sample.write !== null) && <div className="resource-rate">
        <span>读取 {speed(sample.read)}</span><span>写入 {speed(sample.write)}</span>
      </div>}
      {sample.disks.map(d => <Meter key={d.name} label={d.name} value={100 * d.used / d.total}
        detail={capacity(d.used) + ' / ' + capacity(d.total) + ' · 可用 ' + capacity(d.free)}/>)}
      {!sample.disks.length && <small>暂无磁盘信息</small>}
    </section>
    <section className="resource-wide">
      <h3><Network size={16}/>网络</h3>
      {sample.network.map(net => <div className="resource-net" key={net.name}>
        <strong>{net.name}</strong>
        <div><span><ArrowDown size={13}/>{speed(net.rx)}</span><small>接收 {bytes(net.received)}</small></div>
        <div><span><ArrowUp size={13}/>{speed(net.tx)}</span><small>发送 {bytes(net.sent)}</small></div>
      </div>)}
      {!sample.network.length && <small>暂无网卡信息</small>}
    </section>
  </div>;
}

export function ResourceMonitor({ id, name, close }: { id: string; name: string; close: () => void }) {
  const [samples, setSamples] = useState<ResourceSample[]>([]);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    setSamples([]); setError('');
    return pollResources(id, desktop, sample => {
      setError(''); setSamples(old => [...old.slice(-59), sample]);
    }, setError);
  }, [id, retry]);
  const last = samples.at(-1);
  return <Dialog title="资源监控" className="resource-monitor" close={close}>
    <div className="resource-info">
      <strong>{name}</strong><small>{last && last.uptime > 0 && '已运行 ' + uptime(last.uptime)}</small>
    </div>
    {error ? <p role="alert" className="message">{error} <button className="secondary" onClick={() => setRetry(n => n + 1)}><RefreshCw size={14}/>重试</button></p> :
      <p className="resource-note"><i/>每秒采样 · 仅在面板可见时更新</p>}
    {last ? <ResourcePanel samples={samples}/> : !error && <p role="status" className="empty">正在读取服务器状态…</p>}
  </Dialog>;
}
