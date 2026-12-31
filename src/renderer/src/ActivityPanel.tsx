import { useEffect, useState } from 'react';
import { Bell, CircleAlert, CircleCheck, CloudOff, RefreshCw } from 'lucide-react';
import type { AIIntegration, AITool } from '../../shared/contracts';
import { activityLabel, activityTime, toolNames, type Activity, type Preferences } from './activity';
import type { useActivity } from './use-activity';
import { hookIssues } from './use-ai-monitor';
import { Dialog } from './TerminalTools';
import type { OpenTerminal, ServerConnection } from './use-workspace';

export function ActivityIcon({ value, unread }: { value?: Activity; unread?: boolean }) {
  return <i className={'ai-indicator ' + (value?.stale ? 'stale' : value?.phase ?? 'idle') + (unread ? ' unread' : '')}
    aria-label={value ? activityLabel(value) : '空闲'} title={value ? activityLabel(value) : '空闲'}/>;
}

export function StaleBadge({ label }: { label: string }) {
  return <span className="ai-stale" role="img" aria-label={label} title={label}>
    <CloudOff size={15}/><span>待校准</span>
  </span>;
}

export function WorkingBadge({ label }: { label: string }) {
  return <span className="ai-working" role="img" aria-label={label} title={label}>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeOpacity=".24" strokeWidth="1.5"/>
      <path d="M12 4.5C13.4 9.7 14.3 10.6 19.5 12 14.3 13.4 13.4 14.3 12 19.5 10.6 14.3 9.7 13.4 4.5 12 9.7 10.6 10.6 9.7 12 4.5Z"/>
      <g className="ai-orbit">
        <path d="M2 12A10 10 0 0 1 12 2" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.6"/>
        <circle cx="12" cy="2" r="2"/>
      </g>
    </svg><span>工作中</span>
  </span>;
}

type Feed = ReturnType<typeof useActivity>;

function Integrations({ server, active, feed }: { server: ServerConnection; active?: OpenTerminal; feed: Feed }) {
  const [items, setItems] = useState<AIIntegration[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState<AITool>();
  const health = feed.health[server.input.connectionId];
  async function run(action: 'probe' | 'install' | 'repair' | 'remove' | 'test', tool: AITool | '' = '') {
    if (!server.info || busy) return;
    setBusy(true); setMessage(''); setConfirm(undefined);
    try {
      const previous = items.find(i => i.tool === tool);
      const result = await feed.configure(server, action, tool, action === 'repair' ? previous?.repairToken : active?.name);
      setItems(result);
      if (action === 'repair' || (action === 'install' && previous?.updateAvailable)) {
        const updated = result.find(i => i.tool === tool);
        if (!updated?.enabled || updated.repairToken) setMessage('脚本状态已变化，请重新检测。');
        else setMessage((updated.backupName ? '已备份并替换脚本。备份位于 ~/.local/share/nohop-codex/hooks/' + updated.backupName : '已恢复缺失的脚本。') +
          ' 工具配置和离线记录已保留。' + (updated.issue ? hookIssues[updated.issue] : '已重新启动监听。'));
      } else if (action === 'install') setMessage('已安装。请重新启动对应的 CLI，并在 /hooks 中检查和信任新增的规则。');
      if (action === 'remove') setMessage('已移除通知脚本及对应规则，请重新启动该 CLI。');
      if (action === 'test') setMessage('已请求测试，请在通知记录中核对结果。');
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  useEffect(() => { if (server.info?.platform === 'linux') void run('probe'); }, [server.info]);
  return <section>
    <div className="feed-title"><strong>{server.input.alias || server.input.host}</strong>
      {server.info?.platform === 'linux' && <button className="icon" title="重新检测" aria-label="重新检测" disabled={busy} onClick={() => void run('probe')}><RefreshCw size={15} className={busy ? 'spin' : ''}/></button>}
    </div>
    {server.info?.platform === 'linux' ? <>
      {health && <div className={'hook-health' + (health.problem ? ' problem' : '')} role="status">
        {health.problem ? <CircleAlert size={16}/> : <CircleCheck size={16}/>}
        <div><strong>{health.problem ? 'Hook 需要关注' : 'Hook 监听正常'}</strong>
          <small>{health.problem || '脚本和规则检查通过'} · {activityTime(health.checkedAt)}</small></div>
      </div>}
      <p>启用会备份并更新此账号的工具配置，需要 Python 3。重连时自动更新未经修改的已知旧版。每个工具在主机保留近 7 天最多 100 条结束记录，不保存对话内容。卸载会清除对应记录，保留配置备份。</p>
      {!items.length && busy && <p>正在检测…</p>}
      {items.map(({ tool, found, enabled, error, updateAvailable, issue, repairToken }) => <div className="integration" key={tool}>
        <div><strong>{toolNames[tool]}</strong><small>{error || (updateAvailable ? '有新版通知脚本，更新前将备份原文件' : issue ? hookIssues[issue] : enabled ? '已配置' : found ? '已检测到' : '未在 PATH 中找到')}</small></div>
        {enabled && repairToken && (confirm === tool ? <div className="hook-confirm">
          <p>主机上的 {toolNames[tool]} 脚本可能来自更新的客户端或包含自定义修改。确认后会先备份，再用此客户端的内置脚本替换。保留现有规则和离线记录。</p>
          <button className="secondary" onClick={() => setConfirm(undefined)}>取消</button>
          <button className="primary" onClick={() => void run('repair', tool)}>备份并替换</button>
        </div> : <button className="primary" disabled={busy} onClick={() => {
          if (issue === 'modified') { setMessage(''); setConfirm(tool); }
          else void run('repair', tool);
        }}>{updateAvailable ? '更新脚本' : '修复脚本'}</button>)}
        {enabled && <button className="secondary" title="从当前主机发送测试事件" disabled={busy || !active?.id || !!error || issue === 'modified'} onClick={() => void run('test', tool)}>测试</button>}
        <button className={enabled ? 'secondary' : 'primary'} disabled={busy || (!!error && !enabled)} onClick={() => void run(enabled ? 'remove' : 'install', tool)}>{enabled ? '卸载' : '启用'}</button>
      </div>)}
      {message && <p className="message" role="status">{message}</p>}
      <small>测试验证通知通道。Codex 通过 tmux 标题的转圈动画补充运行状态，通过 Action Required 识别提问和手动审批。共享后台无法确认会话时可能跳过结束提醒。agy 的等待提示需要终端转发状态信号。</small>
    </> : <p>{server.info ? '自动安装目前支持 Linux 主机。可开启终端原生提醒。' : '连接后可检测工具。'}</p>}
  </section>;
}

export function ActivityPanel({ feed, server, active, onReturn }: {
  feed: Feed; server?: ServerConnection; active?: OpenTerminal; onReturn: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const [page, setPage] = useState<'integrations' | 'settings' | 'records'>('integrations');
  const unread = feed.records.filter(n => n.unread).length;
  const issues = Object.values(feed.health).filter(item => item.problem);
  const offline = feed.records.filter(n => n.offline && n.unread).length;
  const close = () => { setVisible(false); onReturn(); };
  const { prefs, change } = feed;
  const muted = active ? prefs.muted.includes(active.key) : false;
  return <>
    <button className="feed-bell" aria-label="AI 工具集成与通知" title="AI 工具集成与通知" onClick={() => {
      setPage(unread ? 'records' : 'integrations'); setVisible(true);
    }}><Bell size={16}/><small>通知</small>{unread > 0 && <b>{unread}</b>}
      {issues.length > 0 && <i className="hook-warning" title={issues.map(item => item.server + ' · ' + item.problem).join('\n')}/>}
    </button>
    {visible && <Dialog title="AI 工具集成与通知" close={close}>
      <div className="feed-tabs">
        {([['integrations','工具集成'],['records','通知记录'],['settings','提醒设置']] as const).map(([id,name]) =>
          <button key={id} data-guide={id} aria-pressed={page === id} onClick={() => setPage(id)}>{name}</button>)}
      </div>
      {page === 'integrations' && server && <Integrations key={server.info?.instanceId ?? server.input.connectionId} server={server} active={active} feed={feed}/>}
      {page === 'records' && <div className="feed-list">
        <div className="feed-title"><small>{offline ? offline + ' 条离线补报未读' : '本次运行最近 300 条'}</small>
          <button className="secondary" disabled={!unread} onClick={feed.readAll}>全部已读</button>
          <button className="secondary" disabled={!feed.records.length} onClick={feed.clear}>清空</button>
        </div>
        {!feed.records.length && <p>暂无通知</p>}
        {feed.records.map((n,i) => <button className={n.unread ? 'unread' : ''} key={i} onClick={() => { close(); feed.open(n.id); }}>
          <time dateTime={new Date(n.at).toISOString()}>{activityTime(n.at)}</time><strong>{n.title}</strong>
          <small>{n.offline && <span className="offline-label">离线补报</span>}{n.body}</small>
        </button>)}
      </div>}
      {page === 'settings' && <div className="settings alerts">
        {feed.keepAlive && <>
          <label>SSH 后台保活<input type="checkbox" checked={feed.keepAlive.enabled} onChange={e => feed.keepAlive!.change(e.target.checked)}/></label>
          <small role="status">{feed.keepAlive.message} 系统省电或网络变化仍可能导致断线。</small>
        </>}
        {import.meta.env.MODE === 'android' && <label>Android 系统通知<input type="checkbox" checked={prefs.android} onChange={e => feed.enableAndroid(e.target.checked)}/></label>}
        <label>免打扰<input type="checkbox" checked={prefs.quiet} onChange={e => change({ quiet: e.target.checked })}/></label>
        <label>仅后台会话提醒<input type="checkbox" checked={prefs.background} onChange={e => change({ background: e.target.checked })}/></label>
        {active && <label title={active.name}>静音当前会话<input type="checkbox" checked={muted} onChange={() => change({ muted: muted ? prefs.muted.filter(k => k !== active.key) : [...prefs.muted, active.key] })}/></label>}
        <label>完成提醒阈值<select value={prefs.seconds} onChange={e => change({ seconds: Number(e.target.value) })}>
          {[0,10,30,60,300].map(n => <option value={n} key={n}>{n ? n + ' 秒以上' : '不限时长'}</option>)}
        </select></label>
        {import.meta.env.MODE !== 'android' && <label>系统提示音<select value={prefs.sound} onChange={e => change({ sound: e.target.value as Preferences['sound'] })}>
          <option value="default">系统默认</option><option value="message">消息音</option><option value="silent">静音</option>
        </select></label>}
        <label>终端原生提醒<input type="checkbox" checked={prefs.terminal} onChange={e => change({ terminal: e.target.checked })}/></label>
        <small>允许终端响铃和 OSC 通知提示。任意终端程序都能触发，可能与工具事件重复。免打扰和静音仅保留通知记录。测试会忽略静音和时长限制。</small>
        <footer><button className="secondary" disabled={!active?.id} onClick={() => { if (active) { close(); feed.test(active.id); } }}>测试本机通知</button></footer>
      </div>}
    </Dialog>}
  </>;
}
