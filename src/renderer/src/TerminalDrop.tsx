import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Terminal } from '@xterm/xterm';
import type { TerminalDrop as Drop } from '../../shared/contracts';
import { desktop } from './desktop-api';

export function quotePaths(paths: string[], backend: string) {
  const powershell = backend === 'conpty' || backend === 'local';
  if (paths.some(path => !path || /[\x00-\x1f\x7f-\x9f]/.test(path))) throw Error('路径为空或包含控制字符');
  return paths.map(path => "'" + (powershell ? path.replace(/['\u2018\u2019\u201a\u201b]/g, c => c + c)
    : path.replaceAll("'", "'\\''")) + "'").join(' ') + ' ';
}

export function TerminalDrop({ id, backend, terminal, reset }: {
  id: string; backend: string; terminal: RefObject<Terminal | null>; reset: () => void;
}) {
  const [jobs, setJobs] = useState<Drop[]>([]);
  const clear = useRef(reset);
  clear.current = reset;
  useEffect(() => {
    const timers = new Map<string, number>();
    const off = window.runtime.EventsOn('terminal:drop', (event: Drop) => {
      if (event.id !== id || !terminal.current || timers.has(event.request)) return;
      if (event.done) {
        if (event.paths?.length) {
          try {
            const value = quotePaths(event.paths, backend);
            clear.current();
            terminal.current.paste(value);
          } catch (error) { event = { ...event, error: String(error) }; }
        }
        const request = event.request;
        timers.set(request, window.setTimeout(() => {
          setJobs(prev => prev.filter(job => job.request !== request));
          timers.delete(request);
        }, event.error ? 6500 : 2400));
      }
      setJobs(prev => [...prev.filter(job => job.request !== event.request), event]);
    });
    return () => { off(); timers.forEach(timer => window.clearTimeout(timer)); };
  }, [id, backend, terminal]);
  return <>{jobs.length > 0 && <div className="drop-queue" role="status">{jobs.map(job =>
    <div key={job.request}>
      <span>{job.done ? job.error ? job.file + ' · ' + job.error + (job.paths?.length ? '，已插入前 ' + job.paths.length + ' 个路径' : '') :
        '已插入 ' + job.count + ' 个文件路径' : job.number + '/' + job.count + '　' + job.file + (job.size ? '　' + Math.floor(job.sent / job.size * 100) + '%' : '')}</span>
      {!job.done && <button className="secondary" onClick={() => void desktop.cancelDownload(job.request)}>取消</button>}
    </div>)}</div>}</>;
}
