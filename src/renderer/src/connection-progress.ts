import type { ConnectionProgress } from '../../shared/contracts';

const phases = ['prepare', 'dial', 'handshake', 'verify', 'auth', 'probe'] as const;
const labels = {
  prepare: '准备凭据', dial: '建立网络连接', handshake: 'SSH 握手',
  verify: '校验主机密钥', auth: '身份验证', probe: '检测远端环境',
};

export function connectionStage(progress?: ConnectionProgress) {
  if (!progress) return '准备连接';
  const { hop, jumps, phase } = progress;
  return (hop ? `跳板 ${hop}/${jumps} · ` : '') + labels[phase];
}

// Bridge delivery can be reordered. The destination (hop 0) follows all proxies.
export function isNextStage(previous: ConnectionProgress | undefined, next: ConnectionProgress) {
  if (!phases.includes(next.phase)) return false;
  if (!previous) return true;
  const rank = (p: ConnectionProgress) => (p.hop || p.jumps + 1) * phases.length + phases.indexOf(p.phase);
  return rank(next) > rank(previous);
}
