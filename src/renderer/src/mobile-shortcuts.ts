export interface MobileShortcut {
  id: string; label: string; kind: 'key' | 'text'; key: string; text: string;
  ctrl: boolean; alt: boolean; shift: boolean; enter: boolean;
}
export const shortcutStorageKey = 'nohop.mobile-shortcuts.v1';
export const keyGroups = [
  { label: '特殊键', keys: ['Esc', 'Tab', 'Enter', ' ', '↑', '↓', '←', '→', 'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete', 'Backspace'] },
  { label: '字母', keys: Array.from('abcdefghijklmnopqrstuvwxyz') },
  { label: '数字', keys: Array.from('1234567890') },
  { label: '符号', keys: Array.from('!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~') },
  { label: '功能键', keys: Array.from({ length: 12 }, (_, i) => 'F' + (i + 1)) },
];
export const keyLabel = (key: string) => key === ' ' ? '空格' : key.length === 1 ? key.toUpperCase() : key;
export function shortcutLabel({ ctrl, alt, shift, key }: MobileShortcut) {
  return [ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', keyLabel(key)].filter(Boolean).join('+');
}
export const presets = ['Shift+Tab', 'Ctrl+L', 'Ctrl+R', 'Ctrl+A', 'Ctrl+E', 'Ctrl+U', 'Ctrl+←', 'Ctrl+→', 'Alt+Backspace']
  .map(name => {
    const parts = name.split('+');
    const key = parts.pop()!;
    return { key: key.length === 1 ? key.toLowerCase() : key,
      ctrl: parts.includes('Ctrl'), alt: parts.includes('Alt'), shift: parts.includes('Shift') };
  });
export const defaultShortcuts: MobileShortcut[] = ['Esc', 'Tab', 'Ctrl+C', 'Ctrl+D', 'Ctrl+Z', '↑', '↓', '←', '→'].map((label, index) => ({
  id: `default-${index}`, label, kind: 'key', key: label.startsWith('Ctrl+') ? label.slice(5) : label,
  text: '', ctrl: label.startsWith('Ctrl+'), alt: false, shift: false, enter: false,
}));

export function shortcutData(shortcut: MobileShortcut): string {
  if (shortcut.kind === 'text') return shortcut.text + (shortcut.enter ? '\r' : '');
  const { key, ctrl, alt, shift } = shortcut;
  const modifier = 1 + Number(shift) + 2 * Number(alt) + 4 * Number(ctrl);
  const arrow: Record<string, string> = { '↑': 'A', '↓': 'B', '→': 'C', '←': 'D', Home: 'H', End: 'F' };
  if (Object.hasOwn(arrow, key)) return `\x1b[${modifier === 1 ? '' : `1;${modifier}`}${arrow[key]}`;
  if (/^F[1-4]$/.test(key)) {
    const letter = 'PQRS'[Number(key[1]) - 1];
    return modifier === 1 ? '\x1bO' + letter : `\x1b[1;${modifier}${letter}`;
  }
  const tilde: Record<string, number> = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6,
    F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 };
  if (Object.hasOwn(tilde, key)) return `\x1b[${tilde[key]}${modifier === 1 ? '' : `;${modifier}`}~`;
  const special: Record<string, string> = { Esc: '\x1b', Tab: shift ? '\x1b[Z' : '\t', Enter: '\r', Backspace: '\x7f' };
  let data = Object.hasOwn(special, key) ? special[key] : undefined;
  if (data === undefined) {
    if (key.length !== 1) throw new Error('按键应为一个字符或列表中的特殊键');
    const shifted = '1234567890-=[]\\;\',./`'.indexOf(key);
    data = !shift ? key : shifted < 0 ? key.toUpperCase() : '!@#$%^&*()_+{}|:"<>?~'[shifted];
    if (ctrl) {
      // Existing Ctrl+[ and Ctrl+\ bindings also work with Shift held.
      const code = key.toUpperCase().charCodeAt(0);
      if (data === '?' || key === '8') data = '\x7f';
      else if (data === ' ' || key === '2') data = '\x00';
      else if (key >= '3' && key <= '7') data = String.fromCharCode(Number(key) + 24);
      else if (key === '/' || data === '_') data = '\x1f';
      else if (code >= 64 && code <= 95) data = String.fromCharCode(code & 31);
      else throw new Error('Ctrl 组合键支持字母、空格、2–8 及 @ [ \\ ] ^ _ ?');
    }
  }
  return (alt ? '\x1b' : '') + data;
}

export function readShortcuts(): MobileShortcut[] {
  try {
    const raw = localStorage.getItem(shortcutStorageKey);
    if (raw === null) return defaultShortcuts;
    const values: unknown = JSON.parse(raw);
    if (!Array.isArray(values) || values.length > 40) return defaultShortcuts;
    const ids = new Set<string>();
    for (const value of values) {
      if (!value || typeof value !== 'object' || typeof value.id !== 'string' || ids.has(value.id) || typeof value.label !== 'string' || !value.label.trim() || value.label.length > 32 ||
          (value.kind !== 'key' && value.kind !== 'text') || typeof value.key !== 'string' || typeof value.text !== 'string' || value.text.length > 4096 ||
          !['ctrl', 'alt', 'shift', 'enter'].every(key => typeof value[key] === 'boolean')) return defaultShortcuts;
      shortcutData(value); ids.add(value.id);
    }
    return values;
  } catch { return defaultShortcuts; }
}
