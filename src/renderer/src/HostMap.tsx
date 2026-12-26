import { useEffect, useState } from 'react';
import { Laptop, Network, Server } from 'lucide-react';
import type { SSHHost } from '../../shared/contracts';
import type { ServerConnection } from './use-workspace';
import { desktop } from './desktop-api';
import { Latency } from './LatencyIndicator';
import { errorMessage } from './error-message';

// As in ssh_jumps.go only the first hop of a comma list inherits a route.
export function routeNames(host: SSHHost, aliases: Map<string, SSHHost>) {
  let next = host.proxyJump;
  const result: string[] = [];
  while (next && next.toLowerCase() !== 'none' && result.length < 16) {
    const hops = next.split(',').map(s => s.trim());
    result.unshift(...hops.slice(0, 16));
    const first = hops[0].replace(/^.*@/, '').replace(/:\d+$/, '').toLowerCase();
    if (host.alias.toLowerCase() === first) break;
    next = aliases.get(first)?.proxyJump;
  }
  return result.slice(-16);
}

export function HostMap({ servers, selectHost, connectHost }: {
  servers: ServerConnection[]; selectHost: (id: string) => void; connectHost: (alias: string) => void;
}) {
  const [hosts, setHosts] = useState<SSHHost[]>([]);
  const [error, report] = useState('');
  const [page, setPage] = useState(0);
  useEffect(() => {
    let current = true;
    void desktop.listSSHHosts().then(list => { if (current) setHosts(list); })
      .catch(e => { if (current) report(errorMessage(e)); });
    return () => { current = false; };
  }, []);
  const config = new Map(hosts.map(h => [h.alias.toLowerCase(), h]));
  const online = new Set(servers.filter(s => !s.input.local).map(s => s.input.alias?.toLowerCase()));
  const nodes = [
    ...servers.map(({ input, info }) => ({
      id: input.connectionId, connected: !!info, local: !!input.local,
      host: input.alias && !input.local && config.get(input.alias.toLowerCase()) || {
        alias: input.alias || input.host, host: input.host, port: input.port, proxyJump: input.proxyJumpHost,
      },
    })),
    ...hosts.filter(h => !online.has(h.alias.toLowerCase())).map(host => ({ host, id: '', connected: false, local: false })),
  ];
  const offset = Math.min(page * 8, Math.max(0, Math.floor((nodes.length - 1) / 8) * 8));
  return <>
    <div className="starfield">
      <div className="map-origin"><Laptop size={24}/>这台设备</div>
      {!nodes.length && <p className="empty">暂无主机</p>}
      {nodes.slice(offset, offset + 8).map(({ id, connected, local, host }) => {
        const hops = routeNames(host, config);
        return <div key={id || 'config:' + host.alias} className={'map-path' + (connected ? ' online' : '')}>
          <div className="map-hops">{hops.map((hop, i) => <span key={i}><Network size={14}/>{hop}</span>)}</div>
          <button onClick={() => id ? selectHost(id) : connectHost(host.alias)} title={host.host + ':' + host.port}>
            <Server size={17}/><span><strong>{host.alias}</strong>
              <small>{connected ? '切换' : id ? '重试' : '连接'}{connected && !local && <Latency id={id}/>}</small></span>
          </button>
        </div>;
      })}
    </div>
    {nodes.length > 8 && <div className="studio-options"><button disabled={!offset} onClick={() => setPage(offset / 8 - 1)}>上一页</button>
      {offset / 8 + 1} / {Math.ceil(nodes.length / 8)}<button disabled={offset + 8 >= nodes.length} onClick={() => setPage(offset / 8 + 1)}>下一页</button></div>}
    {error && <p className="message">{error}</p>}
    <p>按 SSH 配置展示跳板。亮线表示已连接，延迟为整条连接的往返时间。点主机连接或切换。</p>
  </>;
}
