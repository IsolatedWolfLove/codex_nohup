// Per-window memory only. Never poll or persist the OS clipboard.
let entries: string[] = [];
const listeners = new Set<() => void>();
function update(next: string[]) {
  entries = next;
  listeners.forEach(fn => fn());
}
export const clipboardHistory = {
  list: () => entries,
  subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  add(value: string) {
    if (value && value.length <= 128 * 1024) update([value, ...entries.filter(text => text !== value)].slice(0, 30));
  },
  remove(value: string) { update(entries.filter(text => text !== value)); },
  clear() { if (entries.length) update([]); },
};
