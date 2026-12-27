import type { ConnectInput } from '../../shared/contracts';
import { serverKey } from './workspace';

type Entry = { key: string; host: string; at: number; stage: string; retries: number; error?: string };
let history: Entry[] = [];
const listeners = new Set<() => void>();
export const connectionLog = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  snapshot: () => history,
  clear() { history = []; listeners.forEach(fn => fn()); },
  record(input: ConnectInput, stage: string, error?: string) {
    const hostKey = input.local || input.alias ? serverKey(input) : JSON.stringify([input.host, input.port, input.username]);
    const key = stage === '资源采样' ? 'resources:' + hostKey : hostKey;
    const previous = history.find(item => item.key === key);
    const retries = previous?.error ? previous.retries + 1 : 0;
    if (stage !== '已连接' && !error && !previous?.error) return;
    history = [{ key, host: input.alias || input.host, at: Date.now(), stage, retries, error }, ...history.slice(0, 49)];
    listeners.forEach(fn => fn());
    return !error && retries > 0;
  },
};

// Native errors may contain arbitrary server text, paths, names or credentials.
// Export a fixed classification instead of trying to redact a free-form string.
export function diagnosticText(entry: Entry) {
  const reason = !entry.error ? '已连接' :
    /资源采样超过 12 秒/.test(entry.error) ? '资源采样超时' :
    /采样通道提前关闭/.test(entry.error) ? '采样通道中断' :
    /资源采样超过 256 行/.test(entry.error) ? '采样输出过多' :
    /会话上限|no more sessions/i.test(entry.error) ? 'SSH 通道不足' :
    /unexpected packet in response to channel open/i.test(entry.error) ? 'SSH 通道响应异常' :
    /timeout|timed out|超时/i.test(entry.error) ? '连接超时' :
    /auth|permission denied|认证/i.test(entry.error) ? '身份验证失败' :
    /host key|指纹/i.test(entry.error) ? '主机密钥校验失败' :
    /refused|拒绝连接/.test(entry.error) ? '连接被拒绝' : '请求失败';
  return [new Date(entry.at).toISOString(), entry.stage, '重试 ' + entry.retries, reason].join(' · ');
}
