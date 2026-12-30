import { useMemo, useState } from 'react';
import type { ConnectInput, PersistentSession } from '../../shared/contracts';
import { sessionHostKey } from './workspace';

export function orderKey(input: ConnectInput) {
  return 'nohop.sessionOrder.' + sessionHostKey(input);
}

export function orderedSessions<T extends { name: string }>(items: T[], names: string[]) {
  if (!names.length) return items;
  const remaining = new Map(items.map(s => [s.name, s]));
  const sorted: T[] = [];
  for (const name of names) {
    const item = remaining.get(name);
    if (item) { sorted.push(item); remaining.delete(name); }
  }
  return sorted.concat([...remaining.values()]);
}

export function moveSession(sections: { name?: string; items: { name: string }[] }[], group: string | undefined, from: number, to: number) {
  const rows = sections.map(section => section.items.map(item => item.name));
  function move<T>(items: T[]) {
    if (Math.min(from, to) < 0 || Math.max(from, to) >= items.length) return;
    items.splice(to, 0, ...items.splice(from, 1));
  }
  if (group) move(rows[sections.findIndex(section => section.name === group)] ?? []);
  else move(rows);
  return rows.flat();
}

export function useSessionOrder(input: ConnectInput | undefined, sessions: PersistentSession[], report: (error: string) => void) {
  const key = input && orderKey(input);
  const [latest, setLatest] = useState<{ key: string; names: string[] }>();
  const names = useMemo(() => {
    if (!key) return [];
    if (latest?.key === key) return latest.names;
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
      if (Array.isArray(saved)) return saved.filter(name => typeof name === 'string');
    } catch { /* Use server order if storage is unavailable. */ }
    return [];
  }, [key, latest]);
  const sorted = useMemo(() => orderedSessions(sessions, names), [sessions, names]);
  function save(names: string[]) {
    if (!key) return;
    setLatest({ key, names });
    try { localStorage.setItem(key, JSON.stringify(names)); }
    catch { report('会话顺序仅在当前页面生效'); }
  }
  return { sorted, save };
}
