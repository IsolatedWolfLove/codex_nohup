import type { PersistentSession, TerminalOpened } from '../../shared/contracts';
import type { DesktopApi } from '../../shared/desktop-api';
import type { SavedTab } from './workspace';

export function requiresManualRetry(message: string) {
  return /取消|cancel|host key|known_hosts|主机密钥|密钥.*变化|SSH 配置/i.test(message);
}

export class RecoveryJob {
  cancelled = false;
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: () => void;

  schedule(delay: number, connect: () => void) {
    if (this.cancelled) return;
    clearTimeout(this.timer);
    // Manual and timed retries consume the same callback before starting
    // the next connect, so repeated clicks cannot race the timer.
    const retry = () => {
      if (this.pending !== retry) return;
      this.pending = undefined;
      clearTimeout(this.timer);
      connect();
    };
    this.pending = retry;
    this.timer = setTimeout(retry, delay);
  }

  retryNow() { this.pending?.(); }

  cancel() {
    this.cancelled = true;
    this.pending = undefined;
    clearTimeout(this.timer);
  }
}

interface Recovery {
  sessions: PersistentSession[];
  grid?: { cols: number; rows: number };
  active: () => string | null;
  current: (tab: SavedTab) => boolean;
  opened: (tab: SavedTab, result: TerminalOpened) => void;
  failed: (tab: SavedTab, error: string) => void;
}

// A newly created screen tab may still have its short name, while screen -ls
// reports PID.name. Keep ambiguous aliases for recovery, preferring exact names.
export function indexSessions(sessions: PersistentSession[]) {
  const index = new Map<string, PersistentSession[]>();
  for (const session of sessions) {
    if (session.backend !== 'screen') continue;
    const alias = /^\d+\.(.+)$/.exec(session.name)?.[1];
    if (!alias) continue;
    const matches = index.get(alias);
    if (matches) matches.push(session);
    else index.set(alias, [session]);
  }
  for (const session of sessions) index.set(session.name, [session]);
  return index;
}

// Publish as soon as each PTY is open. Re-evaluate priority when a slot frees
// up so switching tabs during recovery also changes the next attachment.
export async function restoreTabs(api: Pick<DesktopApi, 'openSession' | 'closeTerminal'>, tabs: SavedTab[], recovery: Recovery) {
  const waiting = [...tabs];
  const index = indexSessions(recovery.sessions);
  async function worker() {
    while (waiting.length) {
      const active = recovery.active();
      const priority = waiting.findIndex(t => t.key === active);
      const [tab] = waiting.splice(Math.max(0, priority), 1);
      if (!recovery.current(tab)) continue;
      const matches = index.get(tab.name) ?? [];
      if (matches.length !== 1) {
        recovery.failed(tab, matches.length ? '存在多个同名会话，请从会话列表选择。' : '远端会话已不存在，可关闭此标签或重新检查。');
        continue;
      }
      try {
        const opened = await api.openSession({ connectionId: tab.connectionId, name: matches[0].name, existingOnly: true, ...recovery.grid });
        if (!recovery.current(tab)) {
          await api.closeTerminal(opened.terminalId).catch(() => undefined);
          continue;
        }
        recovery.opened(tab, opened);
      } catch (error) {
        if (recovery.current(tab)) recovery.failed(tab, error instanceof Error ? error.message : String(error));
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, waiting.length) }, worker));
}
