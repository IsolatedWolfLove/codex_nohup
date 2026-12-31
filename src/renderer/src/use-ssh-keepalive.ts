import { useEffect, useState } from 'react';
import { practicing } from './guide/events';
import type { ServerConnection } from './use-workspace';

declare global {
  interface Window {
    nohopKeepAlive?: { setConnected(online: boolean): void; setEnabled(enable: boolean): void };
  }
}

const messages = {
  off: '开启后，有 SSH 连接时会显示常驻通知，可能增加耗电。',
  idle: '已开启，连接 SSH 后自动保活。',
  pending: '等待应用回到前台启动保活。',
  running: '正在保活。可从常驻通知停止保活，SSH 连接会保留。',
  permission: '保活未启动。请在系统设置中允许通知并开启「SSH 后台保活」通知类别。',
  failed: '系统未能启动保活。请检查后台运行限制，再关闭并重新开启。',
};
type Status = { enabled: boolean; state: keyof typeof messages };

export function useSSHKeepAlive(servers: ServerConnection[]) {
  const native = (import.meta.env.MODE === 'android' || import.meta.env.DEV) && !practicing ? window.nohopKeepAlive : undefined;
  const online = servers.some(s => !!s.info && !s.input.local);
  const [status, set] = useState<Status>({ enabled: false, state: 'off' });
  useEffect(() => {
    if (!native) return;
    const off = window.runtime.EventsOn('ssh:keepalive', (event: Status) => {
      if (typeof event?.enabled === 'boolean' && Object.hasOwn(messages, event.state)) set(event);
    });
    return () => { off(); native.setConnected(false); };
  }, [native]);
  useEffect(() => { native?.setConnected(online); }, [native, online]);
  if (!native) return;
  return { enabled: status.enabled, message: messages[status.state], change: (enabled: boolean) => native.setEnabled(enabled) };
}
