import { useEffect, useState, useSyncExternalStore } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, ArrowUpDown, Check, CircleAlert, Pause, Play, Trash2, X } from 'lucide-react';
import { desktop } from './desktop-api';
import { Dialog } from './TerminalTools';
import { DownloadStatus } from './DownloadStatus';
import { TransferQueue, transferName, inProgress, type Transfer, type TransferServer } from './transfers';
import type { ServerConnection } from './use-workspace';

export function transferServer(server: ServerConnection): TransferServer {
  const { connectionId, alias, host, port, username } = server.input;
  return { id: connectionId, name: alias || host, scope: JSON.stringify([alias || '', server.info?.host || host, port, username]) };
}

export function useTransfers(servers: ServerConnection[]) {
  const [queue] = useState(() => new TransferQueue(desktop));
  useEffect(() => queue.connect(), [queue]);
  useEffect(() => {
    queue.setServers(servers.filter(s => s.info && !s.input.local).map(transferServer));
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
  const progress = running?.progress;
  const percent = progress?.total ? Math.floor((progress.transferred || 0) * 100 / progress.total) + '%' : '';
  const label = running ? (percent || '传输中') : ready ? '待保存' : unfinished.some(t => t.state === 'failed') ? '失败' :
    unfinished.length ? '已暂停' : '传输';
  return <button type="button" className={'transfer-button' + (unfinished.length ? ' pending' : '')} onClick={open}
    title={'传输中心' + (running ? ' · ' + transferName(running) : '')} aria-label="传输中心">
    <ArrowUpDown size={15}/>{label}{unfinished.length > 0 && <b>{unfinished.length}</b>}
  </button>;
}

export function FileTransferSummary({ queue, open, id }: ButtonProps & { id: string }) {
  const tasks = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const pending = tasks.filter(task => task.server.id === id && task.state !== 'done');
  if (!pending.length) return null;
  const active = pending.find(inProgress);
  const ready = pending.filter(t => t.state === 'ready').length;
  const label = [ready && ready + ' 个待保存', pending.some(t => t.state === 'failed') && '有任务失败'].filter(Boolean).join(' · ');
  return <button className="transfer-summary" onClick={open}>
    <ArrowUpDown size={16}/>
    <span>{active ? transferName(active) : '未完成的传输'}{label && ' · ' + label}</span>
    {active?.progress?.total ? <progress aria-label="传输进度" max={active.progress.total} value={active.progress.transferred ?? 0}/> : null}
    <strong>查看 {pending.length} 项</strong>
  </button>;
}

const states = { queued: '排队中', running: '传输中', cancelling: '正在停止', paused: '已暂停', failed: '传输失败',
  ready: '待保存', saving: '正在保存', discarding: '正在移除', done: '已完成' };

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
      <div className="transfer-actions">
        <button className="secondary" onClick={() => setConfirm(false)}>取消</button>
        {upload && <button className="secondary" onClick={() => { setConfirm(false); void queue.discard(id, false); }}>仅移除记录</button>}
        <button className="secondary danger" disabled={upload && !online} onClick={() => { setConfirm(false); void queue.discard(id); }}>
          {upload ? '移除并清理临时文件' : '移除记录与缓存'}</button>
      </div>
    </div>}
    {!confirm && <div className="transfer-actions">
      {(state === 'running' || state === 'queued' || state === 'saving') &&
        <button className="secondary" onClick={() => void queue.pause(id)}><Pause size={14}/>{state === 'saving' ? '取消保存' : kind === 'folder' ? '停止打包' : '暂停'}</button>}
      {paused && <button disabled={!online} className="secondary" onClick={() => queue.retry(id)}><Play size={14}/>{kind === 'folder' ? '重新打包' : '继续传输'}</button>}
      {state === 'ready' && <button disabled={saving} className="primary" onClick={() => void queue.save(id)}><ArrowDownToLine size={15}/>另存为</button>}
      {!active && state !== 'discarding' && <button className="icon" title="移除记录" aria-label={'移除 ' + transferName(task)}
        onClick={() => state === 'done' ? void queue.discard(id) : setConfirm(true)}>{state === 'done' ? <X size={16}/> : <Trash2 size={15}/>}</button>}
    </div>}
  </li>;
}

export function TransferCenter({ queue, close }: { queue: TransferQueue; close: () => void }) {
  const tasks = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const saving = tasks.some(t => t.staged && inProgress(t));
  const active = tasks.filter(t => t.state !== 'done');
  const completed = tasks.filter(t => t.state === 'done').reverse();
  return <Dialog title="传输中心" close={close} className="transfer-center">
    <div className="transfer-counts">
      <span>{active.length} 个未完成 · {completed.length} 个已完成</span>
      {!!completed.length && <button onClick={() => queue.clearDone()}><Check size={14}/>清除已完成</button>}
    </div>
    {queue.warning && <p className="message">{queue.warning}</p>}
    {tasks.length ? <>
      <p>关闭此窗口可继续工作。后台下载完成后，点「另存为」选择保存位置。</p>
      <ul>{[...active, ...completed].map(t => <TransferItem key={t.id} queue={queue} task={t} saving={saving}/>)}</ul>
    </> : <p className="empty">暂无传输任务，可从 SFTP 文件页上传或下载。</p>}
  </Dialog>;
}
