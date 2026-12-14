import { useSyncExternalStore } from 'react';

const measurements = new Map<string, number>();
const subscribers = new Set<() => void>();

function subscribe(notify: () => void) {
  subscribers.add(notify);
  return () => { subscribers.delete(notify); };
}

export function setLatency(id: string, ms?: number) {
  if (ms === measurements.get(id)) return;
  if (ms === undefined) measurements.delete(id);
  else measurements.set(id, ms);
  subscribers.forEach(notify => notify());
}

export function useLatency(id: string) {
  return useSyncExternalStore(subscribe, () => measurements.get(id));
}
