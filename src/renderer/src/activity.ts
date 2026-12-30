import type { AIPhase, AITool } from '../../shared/contracts';
import { sessionKey } from './workspace';

export const toolNames = { claude: 'Claude Code', agy: 'agy', codex: 'Codex', terminal: '终端' };
export const phaseNames = { running: '执行中', waiting: '等待确认或输入', background: '后台运行中',
  failed: '执行异常', done: '本轮结束', cancelled: '已取消', test: '测试通知', attention: '请求关注' };
export type Phase = AIPhase | 'attention';
export type Tool = AITool | 'terminal';
export type Activity = { tool: Tool; phase: Phase; start?: number; at: number; stale?: boolean };
export type SessionActivity = Activity & { connectionId: string; name: string };
// A tab can have no PTY or acquire a different one when reconnecting. Screen
// also reports PID.name to the client but only name to hooks.
export function activityKey({ connectionId, name, backend }: { connectionId: string; name: string; backend?: string }) {
  return sessionKey(connectionId, backend === 'screen' ? name.replace(/^\d+\./, '') : name);
}
export const liveWait = (signal?: Activity) => signal?.phase === 'waiting' && !signal.stale;
export const activePhase = (phase: Phase) => phase === 'running' || phase === 'waiting' || phase === 'background';
export function activityTime(at: number) {
  const date = new Date(at);
  const clock = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
  return date.toDateString() === new Date().toDateString() ? clock : (date.getMonth() + 1) + '/' + date.getDate() + ' ' + clock;
}
export type Preferences = { quiet: boolean; background: boolean; seconds: number; sound: 'default' | 'silent' | 'message'; terminal: boolean; android: boolean; muted: string[] };
export const defaults: Preferences = { quiet: false, background: true, seconds: 0, sound: 'default', terminal: false, android: false, muted: [] };
export const prefKey = 'nohop.ai.settings.v1';
export function preferences(): Preferences {
  try {
    const p = JSON.parse(localStorage.getItem(prefKey) || '{}');
    return { quiet: p.quiet === true, background: p.background !== false, terminal: p.terminal === true, android: p.android === true,
      seconds: [0, 10, 30, 60, 300].includes(p.seconds) ? p.seconds : 0,
      sound: ['silent', 'message'].includes(p.sound) ? p.sound : 'default', muted: Array.isArray(p.muted) ? p.muted : [] };
  } catch { return defaults; }
}

export function activity(previous: Activity | undefined, tool: Tool, phase: Phase, at: number, identified = false): Activity | null {
  const active = previous && activePhase(previous.phase);
  // Only legacy events need a time-based duplicate filter. Retained results
  // have already been deduplicated by ID, even when two turns finish quickly.
  if (previous && !previous.stale && previous.tool === tool && previous.phase === phase && phase !== 'test' &&
      (active || (!identified && at - previous.at < 1800))) return null;
  const start = active && previous.tool === tool ? previous.start : phase === 'running' ? at : undefined;
  return { phase, tool, at, start };
}
export function shouldAlert(event: Activity, prefs: Preferences, key: string, focused: boolean) {
  if (event.phase === 'test') return true;
  if (prefs.quiet || prefs.muted.includes(key) || (focused && prefs.background)) return false;
  if (event.phase === 'done') return !prefs.seconds || (event.start !== undefined && event.at - event.start >= prefs.seconds * 1000);
  return ['failed', 'waiting', 'attention'].includes(event.phase);
}
export function activityLabel(event: Activity) {
  const seconds = event.start !== undefined && ['done', 'failed'].includes(event.phase) ? Math.max(0, Math.floor((event.at - event.start) / 1000)) : 0;
  const elapsed = seconds >= 60 ? Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒' : seconds + ' 秒';
  return toolNames[event.tool] + ' · ' + phaseNames[event.phase] + (seconds ? ' · ' + elapsed : '') + (event.stale ? ' · 断线前状态，待校准' : '');
}

export function terminalSignal(code: number, data: string): Phase | undefined {
  if (code === 9 && data.startsWith('4;')) {
    const status = data.split(';', 3)[1];
    if (status === '4') return 'waiting';
    if (status === '2') return 'failed';
    return;
  }
  if ((code === 9 && !!data) || (code === 777 && data.startsWith('notify;')) || code === 7) return 'attention';
}
