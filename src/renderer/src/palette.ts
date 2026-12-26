export type Command = { name: string; run: () => void };
export function fuzzyMatch(name: string, term: string) {
  let start = 0;
  const text = name.toLowerCase();
  for (const c of term.toLowerCase().replace(/\s/g, '')) {
    const pos = text.indexOf(c, start);
    if (pos < 0) return false;
    start = pos + 1;
  }
  return true;
}
export function savedCommands(key: 'recent' | 'stars'): string[] {
  try {
    const list = JSON.parse(localStorage.getItem('nohop.palette.' + key) || '[]');
    return Array.isArray(list) ? list.filter(v => typeof v === 'string') : [];
  } catch { return []; }
}
export function saveCommands(key: 'recent' | 'stars', list: string[]) {
  try { localStorage.setItem('nohop.palette.' + key, JSON.stringify(list)); } catch { /* optional */ }
}
