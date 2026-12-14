import type { PersistentSession, TerminalOpened } from '../../shared/contracts';
import type { DesktopApi } from '../../shared/desktop-api';
import type { SavedTab } from './workspace';

interface Recovery {
  sessions: PersistentSession[];
  grid?: { cols: number; rows: number };
  active: () => string | null;
  current: (tab: SavedTab) => boolean;
  opened: (tab: SavedTab, result: TerminalOpened) => void;
  failed: (tab: SavedTab, error: string) => void;
}

// Publish as soon as each PTY is open. Re-evaluate priority when a slot frees
// up so switching tabs during recovery also changes the next attachment.
export async function restoreTabs(api: Pick<DesktopApi, 'openSession' | 'closeTerminal'>, tabs: SavedTab[], recovery: Recovery) {
  const waiting = [...tabs];
  async function worker() {
    while (waiting.length) {
      const active = recovery.active();
      const index = waiting.findIndex(t => t.key === active);
      const [tab] = waiting.splice(Math.max(0, index), 1);
      if (!recovery.current(tab)) continue;
      const { sessions, grid } = recovery;
      const exact = sessions.find(s => s.name === tab.name);
      const matches = exact ? [exact] : sessions.filter(s => s.backend === 'screen' && s.name.endsWith('.' + tab.name));
      if (matches.length !== 1) {
        recovery.failed(tab, matches.length ? '存在多个同名会话，请从会话列表选择。' : '远端会话已不存在，可关闭此标签或重新检查。');
        continue;
      }
      try {
        const opened = await api.openSession({ connectionId: tab.connectionId, name: matches[0].name, existingOnly: true, ...grid });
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
