import { titles } from './chapters';
import { workspaceKey } from '../workspace';

export const guideKey = 'nohop.guide.v1';
export type Status = 'learning' | 'done' | 'skipped';
export interface Position { id: number; index: number; real: boolean; course: boolean }
export type Progress = Record<number, Omit<Position, 'id'> & { status: Status }>;

// Whitelist the entire persisted record, even if the stored JSON was edited.
// In particular there is no field for user input, terminal output or a host.
export function readProgress(storage: Pick<Storage, 'getItem'>) {
  const progress: Progress = {};
  try {
    const raw = storage.getItem(guideKey);
    if (raw === null) return { progress, welcome: storage.getItem(workspaceKey) === null };
    const value = JSON.parse(raw);
    titles.forEach((_, i) => {
      const item = value?.[i + 1];
      if (!item || !['learning', 'done', 'skipped'].includes(item.status)) return;
      progress[i + 1] = { status: item.status, real: item.real === true, course: i < 2 && item.course === true,
        index: Number.isSafeInteger(item.index) && item.index >= 0 ? item.index : 0 };
    });
  } catch { /* Private storage or a damaged record must not block the app. */ }
  return { progress, welcome: false };
}

export function savePosition(progress: Progress, position: Position, status: Status): Progress {
  const { id, real, index, course } = position;
  return { ...progress, [id]: { real, index, course, status } };
}

export function skipAll(progress: Progress) {
  const next = { ...progress };
  titles.forEach((_, i) => {
    if (next[i + 1]?.status !== 'done') next[i + 1] = { status: 'skipped', index: 0, real: false, course: false };
  });
  return next;
}
