import { useEffect, useState, useSyncExternalStore } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, ArrowUpDown, Check, CircleAlert, Clock, LoaderCircle, Pause, Play, Save, Trash2, X } from 'lucide-react';
import { desktop } from './desktop-api';
import { Dialog } from './TerminalTools';
import { bytes, DownloadStatus } from './DownloadStatus';
import { sameServer, transferHandle, TransferQueue, transferName, inProgress, maxTransfers, type TransferMode, type Transfer, type TransferServer } from './transfers';
import type { ServerConnection } from './use-workspace';

export function transferServer(server: ServerConnection): TransferServer {
  const { connectionId, alias, host, port, username } = server.input;
  return { id: connectionId, instanceId: server.info?.instanceId, identity: server.info?.serverIdentity, name: alias || host, scope: JSON.stringify([alias || '', server.info?.host || host, port, username]) };
}

const modeKey = (server: TransferServer) => 'nohop.transferMode.' + server.scope;
function readMode(server: TransferServer): TransferMode {
  try {
    const saved = localStorage.getItem(modeKey(server));
    if (saved && /^custom:([1-9]|1[0-6])$/.test(saved)) return saved as TransferMode;
    if (saved === 'interactive' || saved === 'throughput') return saved;
  } catch { /* Use the automatic policy when storage is disabled. */ }
  return 'auto';
}

function TransferPolicy({ server, queue }: { server: TransferServer; queue: TransferQueue }) {
  const [mode, setMode] = useState(() => readMode(server));
  const [error, setError] = useState('');
  const [changing, setChanging] = useState(false);
  async function change(next: TransferMode) {
    setChanging(true); setError('');
    try {
      await desktop.setTransferMode(transferHandle(server), next);
      queue.setMode(server, next);
      setMode(next);
      try { localStorage.setItem(modeKey(server), next); }
      catch { setError('仅对本次连接生效'); }
    } catch { setError('无法更改传输策略，请检查连接'); }
    finally { setChanging(false); }
  }
  return <div>
    <label className="transfer-policy"><span>{server.name}</span>
      <select value={mode} disabled={changing} aria-label={server.name + ' 传输策略'} onChange={event => void change(event.target.value as TransferMode)}>
        <option value="auto">自动调节 · 4 项</option><option value="interactive">交互优先 · 1 项</option><option value="throughput">速度优先 · 8 项</option>
        <optgroup label="自定义并发上限">{Array.from({ length: maxTransfers }, (_, i) =>
          <option key={i} value={'custom:' + (i + 1)}>并行 {i + 1} 项</option>)}</optgroup>
      </select>
    </label>
    {error && <small role="status">{error}</small>}
  </div>;
}

export function useTransfers(servers: ServerConnection[]) {
  const [queue] = useState(() => new TransferQueue(desktop));
  useEffect(() => queue.connect(), [queue]);
  useEffect(() => {
    const online = servers.filter(s => s.info && !s.input.local).map(transferServer);
    const previous = queue.onlineServers();
    for (const server of online) {
      if (previous.some(s => transferHandle(s) === transferHandle(server) && s.scope === server.scope)) continue;
      const mode = readMode(server);
      queue.setMode(server, mode);
      if (mode !== 'auto') void desktop.setTransferMode(transferHandle(server), mode).catch(() => {
        if (queue.onlineServers().some(s => transferHandle(s) === transferHandle(server) && s.scope === server.scope)) {
          queue.setMode(server, 'auto');
          queue.warn('传输策略恢复失败，当前连接使用自动调节');
        }
      });
    }
    queue.setServers(online);
  }, [queue, servers]);
  return queue;
}

type ButtonProps = { queue: TransferQueue; open: () => void };
export function TransferButton({ queue, open, pendingOnly }: ButtonProps & { pendingOnly?: boolean }) {
  const tasks = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const unfinished = tasks.filter(t => t.state !== 'done');
  if (pendingOnly && !unfinished.length) return null;
  const running = unfinished.find(inProgress);
  const ready = unfinished.filter(t => t.state === 'ready').length;
  const count = unfinished.filter(inProgress).length;
  const progress = running?.progress;
  const percent = progress?.total ? Math.floor((progress.transferred || 0) * 100 / progress.total) + '%' : '';
  const label = count > 1 ? count + ' 项进行中' : running ? (percent || '传输中') : ready ? '待保存' : unfinished.some(t => t.state === 'failed') ? '失败' :
    unfinished.length ? '已暂停' : '传输';
  return <button type="button" className={'transfer-button' + (unfinished.length ? ' pending' : '')} onClick={open}
    title={'传输中心' + (running ? ' · ' + transferName(running) : '')} aria-label="传输中心">
    <ArrowUpDown size={15}/>{label}{unfinished.length > 0 && <b>{unfinished.length}</b>}
  </button>;
}

export function FileTransferSummary({ queue, open, server }: ButtonProps & { server: TransferServer }) {
  const tasks = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const pending = tasks.filter(task => task.server.id === server.id && sameServer(server, task.server) && task.state !== 'done');
  if (!pending.length) return <button className="transfer-summary empty-summary" onClick={open}>
    <ArrowUpDown size={16}/><span>可连续下载多个文件，也可勾选后批量下载</span><strong>传输中心</strong>
  </button>;
  const running = pending.filter(inProgress);
  const active = running.length === 1 ? running[0] : undefined;
  const queued = pending.filter(t => t.state === 'queued').length;
  const ready = pending.filter(t => t.state === 'ready').length;
  const speed = running.reduce((sum, t) => sum + (t.state === 'running' ? t.progress?.bytesPerSecond || 0 : 0), 0);
  const label = [speed > 0 && bytes(speed) + '/s', queued && queued + ' 项排队', ready && ready + ' 个待保存', pending.some(t => t.state === 'failed') && '有任务失败'].filter(Boolean).join(' · ');
  return <button className="transfer-summary" onClick={open}>
    <ArrowUpDown size={16}/>
    <span>{running.length > 1 ? running.length + ' 项进行中' : active ? transferName(active) : '未完成的传输'}{label && ' · ' + label}</span>
    {active?.progress?.total ? <progress aria-label="传输进度" max={active.progress.total} value={active.progress.transferred ?? 0}/> : null}
    <strong>查看 {pending.length} 项</strong>
  </button>;
}

const states = { queued: '排队中', running: '传输中', cancelling: '正在停止', paused: '已暂停', failed: '传输失败',
  ready: '待保存', saving: '正在保存', discarding: '正在移除', done: '已完成' };

// Subscribe only to this row, so progress on other files does not redraw the directory.
export function DownloadAction({ queue, open, server, file, busy, start }: ButtonProps & {
  server: TransferServer; file: { path: string; name: string; isDir: boolean }; busy: boolean; start: () => void;
}) {
  const task = useSyncExternalStore(queue.subscribe, () => queue.snapshot().find(t =>
    t.server.id === server.id && sameServer(server, t.server) && t.kind !== 'upload' && t.state !== 'done' && t.path === file.path));
  const ready = task?.state === 'ready';
  const progress = task?.state === 'running' && task.progress;
  const percent = progress && progress.total ? Math.floor(100 * (progress.transferred ?? 0) / progress.total) + '%' : '';
  const label = ready ? '另存为' : task ? percent || states[task.state] : file.isDir ? '打包 ZIP' : '下载';
  const Icon = ready ? Save : task?.state === 'queued' ? Clock : task && inProgress(task) ? LoaderCircle :
    task?.state === 'failed' ? CircleAlert : task ? Pause : ArrowDownToLine;
  return <button disabled={busy} title={label} aria-label={label + ' ' + file.name}
    onClick={() => !task ? start() : ready ? void queue.save(task.id) : open()}>
    <Icon size={15} className={Icon === LoaderCircle ? 'spin' : ''}/><span>{label}</span>
  </button>;
}

function TransferItem({ queue, task, saving }: { queue: TransferQueue; task: Transfer; saving: boolean }) {
  const [confirmState, setConfirmState] = useState<Transfer['state']>();
  const { kind, id, state, destination, server, error } = task;
  const confirm = state === confirmState;
  const setConfirm = (value: boolean) => setConfirmState(value ? state : undefined);
  const upload = kind === 'upload';
  const online = queue.canRetry(task);
  const Icon = upload ? ArrowUpFromLine : ArrowDownToLine;
  const paused = state === 'paused' || state === 'failed';
  const active = inProgress(task);
  return <li className={'transfer-item ' + state}>
    <div className="transfer-heading">
      <Icon size={16}/><strong>{transferName(task)}</strong><small>{states[state]}</small>
    </div>
    <div className="transfer-source">{server.name} · {upload ? '上传到' : kind === 'folder' ? '打包' : '下载'} {task.path}</div>
    {destination && !upload && <div className="transfer-source">{destination.startsWith('content://') ? '已保存到所选位置' : '已保存到 ' + destination}</div>}
    {active && (task.progress ? <DownloadStatus progress={task.progress} filename={transferName(task)}/> :
      <p role="status">{upload ? '正在准备上传或校验续传文件…' : '正在准备下载…'}</p>)}
    {error && <p className="message" role="alert"><CircleAlert size={14}/> {error}</p>}
    {paused && !online && <p>重新连接 {server.name} 后可继续。</p>}
    {confirm && !active && <div className="transfer-confirm" role="alert">
      <p>{upload ? '移除此上传记录？可同时清理远端未完成的 .part 文件，已上传成功的文件会保留。' : '移除记录及本机缓存？未保存的下载进度将丢失。'}</p>
      {upload && <div className="transfer-source">临时文件 <code>{task.path.slice(0, task.path.lastIndexOf('/') + 1)}.nohop-upload-{id}.part</code></div>}
      <div className="transfer-actions">
        <button className="secondary" onClick={() => setConfirm(false)}>取消</button>
        {upload && <button className="secondary" onClick={() => { setConfirm(false); void queue.discard(id, false); }}>仅移除记录</button>}
        <button className="secondary danger" disabled={upload && !online} onClick={() => { setConfirm(false); void queue.discard(id); }}>
          {upload ? '移除并清理临时文件' : '移除记录与缓存'}</button>
      </div>
    </div>}
    {!confirm && <div className="transfer-actions">
      {(state === 'running' || state === 'queued' || state === 'saving') &&
        <button data-guide="pause" className="secondary" onClick={() => void queue.pause(id)}><Pause size={14}/>{state === 'saving' ? '取消保存' : kind === 'folder' ? '停止打包' : '暂停'}</button>}
      {paused && <button data-guide="resume" disabled={!online} className="secondary" onClick={() => queue.retry(id)}><Play size={14}/>{kind === 'folder' ? '重新打包' : '继续传输'}</button>}
      {state === 'ready' && <button disabled={saving} className="primary" onClick={() => void queue.save(id)}><ArrowDownToLine size={15}/>另存为</button>}
      {!active && state !== 'discarding' && <button className="icon" title="移除记录" aria-label={'移除 ' + transferName(task)}
        onClick={() => state === 'done' ? void queue.discard(id) : setConfirm(true)}>{state === 'done' ? <X size={16}/> : <Trash2 size={15}/>}</button>}
    </div>}
  </li>;
}

export function TransferCenter({ queue, close }: { queue: TransferQueue; close: () => void }) {
  const tasks = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const [page, setPage] = useState(0);
  const pageSize = 30;
  const pages = Math.max(1, Math.ceil(tasks.length / pageSize));
  const index = Math.min(page, pages - 1);
  const saving = tasks.some(t => t.staged && inProgress(t));
  const active = tasks.filter(t => t.state !== 'done');
  const completed = tasks.filter(t => t.state === 'done').reverse();
  const visible = [...active, ...completed].slice(index * pageSize, (index + 1) * pageSize);
  return <Dialog title="传输中心" close={close} className="transfer-center">
    <div className="transfer-counts">
      <span>{active.length} 个未完成 · {completed.length} 个已完成</span>
      {!!completed.length && <button onClick={() => queue.clearDone()}><Check size={14}/>清除已完成</button>}
    </div>
    {!!queue.onlineServers().length && <details className="transfer-policies">
      <summary>传输策略</summary>
      <p>每台服务器可同时传多个文件，全局最多 16 项。自动调节会在打字时降低传输负载。降低上限不会中断正在传输的文件。</p>
      {queue.onlineServers().map(server => <TransferPolicy key={server.id} server={server} queue={queue}/>)}
    </details>}
    {queue.warning && <p className="message">{queue.warning}</p>}
    {tasks.length ? <>
      <p>关闭此窗口可继续工作。后台下载完成后，点「另存为」选择保存位置。</p>
      {pages > 1 && <nav aria-label="传输任务分页" className="file-pages">
        <button type="button" disabled={!index} onClick={() => setPage(index - 1)}>上一页</button>
        <select aria-label="传输任务页码" value={index} onChange={event => setPage(Number(event.target.value))}>
          {Array.from({ length: pages }, (_, i) => <option key={i} value={i}>{i + 1} / {pages}</option>)}
        </select>
        <button type="button" disabled={index === pages - 1} onClick={() => setPage(index + 1)}>下一页</button>
      </nav>}
      <ul>{visible.map(t => <TransferItem key={t.id} queue={queue} task={t} saving={saving}/>)}</ul>
    </> : <p className="empty">暂无传输任务，可从 SFTP 文件页上传或下载。</p>}
  </Dialog>;
}
