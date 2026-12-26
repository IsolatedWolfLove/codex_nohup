import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultShortcuts, keyGroups, presets, readShortcuts, shortcutData, shortcutLabel, shortcutStorageKey } from './mobile-shortcuts';

afterEach(() => vi.unstubAllGlobals());
describe('mobile shortcuts', () => {
  const shortcut = defaultShortcuts[0];
  it('encodes control characters and modified navigation keys', () => {
    expect(shortcutData({ ...shortcut, key: 'c', ctrl: true })).toBe('\x03');
    expect(shortcutData({ ...shortcut, key: ' ', ctrl: true })).toBe('\x00');
    expect(shortcutData({ ...shortcut, key: 'x', alt: true })).toBe('\x1bx');
    expect(shortcutData({ ...shortcut, key: '↑', ctrl: true, shift: true })).toBe('\x1b[1;6A');
    expect(shortcutData({ ...shortcut, key: 'Delete', ctrl: true })).toBe('\x1b[3;5~');
    expect(shortcutData({ ...shortcut, key: 'Tab', shift: true })).toBe('\x1b[Z');
    expect(() => shortcutData({ ...shortcut, key: 'command' })).toThrow('一个字符');
  });
  it('offers terminal shortcuts without typing any key name', () => {
    const keys = keyGroups.flatMap(group => group.keys);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining([' ', 'Tab', 'Insert', 'PageUp', '↑', 'a', '9', '\\', '`', 'F1', 'F12']));
    for (const key of keys) expect(shortcutData({ ...shortcut, key })).toBeTruthy();
    for (const preset of presets) {
      expect(keys).toContain(preset.key);
      expect(shortcutData({ ...shortcut, ...preset })).toBeTruthy();
    }
    expect(shortcutLabel({ ...shortcut, ctrl: true, key: ' ' })).toBe('Ctrl+空格');
    expect(shortcutLabel({ ...shortcut, ctrl: true, alt: true, key: 'a' })).toBe('Ctrl+Alt+A');
  });

  it('encodes function keys, Insert and shifted punctuation', () => {
    expect(shortcutData({ ...shortcut, key: 'F1' })).toBe('\x1bOP');
    expect(shortcutData({ ...shortcut, key: 'F4', shift: true })).toBe('\x1b[1;2S');
    expect(shortcutData({ ...shortcut, key: 'F5' })).toBe('\x1b[15~');
    expect(shortcutData({ ...shortcut, key: 'F12', ctrl: true })).toBe('\x1b[24;5~');
    expect(shortcutData({ ...shortcut, key: '[', ctrl: true, shift: true })).toBe('\x1b');
    expect(shortcutData({ ...shortcut, key: '2', ctrl: true })).toBe('\x00');
    expect(shortcutData({ ...shortcut, key: 'Insert' })).toBe('\x1b[2~');
    expect(shortcutData({ ...shortcut, key: '2', shift: true })).toBe('@');
    expect(shortcutData({ ...shortcut, key: '\\', shift: true })).toBe('|');
    expect(() => shortcutData({ ...shortcut, key: 'constructor' })).toThrow('一个字符');
  });

  it('does not submit saved text unless Enter is explicitly enabled', () => {
    expect(shortcutData({ ...shortcut, kind: 'text', text: 'codex resume', enter: false })).toBe('codex resume');
    expect(shortcutData({ ...shortcut, kind: 'text', text: 'codex resume', enter: true })).toBe('codex resume\r');
  });
  it('restores ordered custom keys and an intentionally empty toolbar, rejecting corrupted settings', () => {
    const getItem = vi.fn().mockReturnValue(JSON.stringify([defaultShortcuts[2], defaultShortcuts[0]]));
    vi.stubGlobal('localStorage', { getItem });
    expect(readShortcuts().map(key => key.label)).toEqual(['Ctrl+C', 'Esc']);
    expect(getItem).toHaveBeenCalledWith(shortcutStorageKey);
    getItem.mockReturnValue('[]'); expect(readShortcuts()).toEqual([]);
    getItem.mockReturnValue(JSON.stringify([{ ...shortcut, key: 'not a key' }])); expect(readShortcuts()).toEqual(defaultShortcuts);
    getItem.mockReturnValue('{broken'); expect(readShortcuts()).toEqual(defaultShortcuts);
  });
});
