import type { OpenTerminal } from './use-workspace';

export const closeMinutes = [5, 10, 15, 30, 60, 120, 240, 480, 0];
export const defaultCloseMinutes = 30;
export const closeMinutesKey = 'nohop.tabIdleMinutes';

export function readCloseMinutes() {
  try {
    const raw = localStorage.getItem(closeMinutesKey);
    if (raw && closeMinutes.includes(Number(raw))) return Number(raw);
  } catch { /* The in-memory preference still works. */ }
  return defaultCloseMinutes;
}

// A parked tab changes its terminal ID on resume. Track visibility by tab key.
export function idleTabs(tabs: OpenTerminal[], visible: Set<string | null>, detached: ReadonlySet<string> | undefined,
  since: Map<string, number>, minutes: number, now: number) {
  const hidden = new Map<string, number>();
  const expired: OpenTerminal[] = [];
  let delay = Infinity;
  if (minutes) for (const tab of tabs) {
    if (visible.has(tab.key) || detached?.has(tab.key)) continue;
    const start = since.get(tab.key) ?? now;
    const remaining = start + minutes * 60_000 - now;
    if (remaining <= 0) expired.push(tab);
    else {
      hidden.set(tab.key, start);
      delay = Math.min(delay, remaining);
    }
  }
  return { hidden, expired, delay };
}
