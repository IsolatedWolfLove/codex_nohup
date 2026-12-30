import { useState } from 'react';
import { ArrowUpRight, Bot, ChevronDown, CircleAlert, RefreshCw } from 'lucide-react';
import { activityLabel, activityTime, toolNames } from './activity';
import type { AITask } from './use-activity';
import type { HookHealth } from './use-ai-monitor';

const names = { waiting: '等待中', working: '工作中', done: '已完成', other: '异常或取消', stale: '待校准' };
type Group = keyof typeof names;
function group({ event }: AITask): Group {
  if (event.stale) return 'stale';
  if (event.phase === 'waiting') return 'waiting';
  if (event.phase === 'running' || event.phase === 'background') return 'working';
  return event.phase === 'done' ? 'done' : 'other';
}
export function IslandAI({ tasks, health, open, retry }: {
  tasks: AITask[]; health: HookHealth[]; open: (id: string) => void; retry?: (connectionId: string) => void;
}) {
  const [filter, choose] = useState<Group | 'offline'>();
  const [expanded, expand] = useState(true);
  const counts = { waiting: 0, working: 0, done: 0, other: 0, stale: 0 };
  for (const task of tasks) counts[group(task)]++;
  const offline = tasks.filter(task => task.offline);
  const active = filter && (filter === 'offline' ? offline.length : counts[filter]) ? filter : undefined;
  const rows = active === 'offline' ? offline : active ? tasks.filter(task => group(task) === active) : tasks;
  const problems = health.filter(item => item.problem);
  if (!tasks.length && !health.length) return null;
  return <section className="island-ai" aria-label="AI 任务总览">
    <div className="island-ai-head">
      <button type="button" aria-expanded={expanded} onClick={() => expand(value => !value)}>
        <Bot size={16}/><strong>AI 任务总览</strong><ChevronDown size={14}/>
      </button>
      <small className={problems.length ? 'warning' : ''}>{problems.length ? problems.length + ' 台异常' : health.length ? health.length + ' 台监听中' : ''}</small>
      {offline.length > 0 && <button type="button" className="island-offline" aria-pressed={expanded && active === 'offline'}
        title="只看离线补报" onClick={() => { choose(expanded && active === 'offline' ? undefined : 'offline'); expand(true); }}>
        补报 {offline.length}
      </button>}
    </div>
    {expanded && <>
      {problems.map(item => <div className="island-hook-issue" key={item.connectionId}>
        <CircleAlert size={14}/><span>{item.server} · {item.problem}</span>
        {retry && !item.disconnected && <button type="button" aria-label={'重新检测 ' + item.server + ' 的 Hook'} title="重新检测 Hook" onClick={() => retry(item.connectionId)}><RefreshCw size={14}/></button>}
      </div>)}
      <div className="island-ai-counts" role="group" aria-label="按 AI 任务状态筛选">
        {(Object.keys(names) as Group[]).filter(key => counts[key] || (key !== 'other' && key !== 'stale')).map(key =>
          <button type="button" key={key} data-phase={key} aria-pressed={active === key} disabled={!counts[key]}
            onClick={() => choose(active === key ? undefined : key)}>{names[key]} <b>{counts[key]}</b></button>)}
      </div>
      {rows.length > 0 && <div className="island-ai-list" key={active ?? 'all'}>
        {rows.map((task, index) => {
          const { event, title, id } = task;
          const state = group(task);
          const label = event.phase === 'failed' ? '异常' : event.phase === 'cancelled' ? '已取消' : names[state];
          const detail = [activityLabel(event), task.offline && '离线补报', new Date(event.at).toLocaleString()].filter(Boolean).join(' · ');
          return <button type="button" className="island-ai-row" data-phase={state} key={id + '-' + event.at + '-' + index}
            title={title + ' · ' + detail} aria-label={title + ' · ' + label + ' · ' + detail} onClick={() => open(id)}>
            <i/><span><strong>{title}</strong><small>{toolNames[event.tool]} · {label}
              {task.offline && <em>补报</em>}{task.unread && <em>未读</em>}</small></span>
            <time dateTime={new Date(event.at).toISOString()}>{activityTime(event.at)}</time><ArrowUpRight size={14}/>
          </button>;
        })}
      </div>}
    </>}
  </section>;
}
