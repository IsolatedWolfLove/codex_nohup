import { desktop } from './desktop-api';
import type { OpenTerminal } from './use-workspace';

export type FileAction = (path: string, download: boolean) => void;

export async function workingDirectory(tab?: OpenTerminal) {
  if (tab?.id && tab.backend === 'tmux') {
    try { return await desktop.terminalDirectory(tab.id) || tab.cwd || ''; }
    catch { /* Fall back to the directory used when creating this session. */ }
  }
  return tab?.cwd || '';
}

export const absoluteRemote = (value: string) => /^(?:[\\/]|[a-z]:[\\/])/i.test(value);

export function joinRemote(value: string, base: string, home: string) {
  const normalized = value.replaceAll('\\', '/');
  home = home.replaceAll('\\', '/');
  if (!normalized || normalized === '~') return home;
  if (normalized.startsWith('~/')) return home.replace(/\/$/, '') + normalized.slice(1);
  if (absoluteRemote(normalized)) return normalized;
  const dir = (base || home).replaceAll('\\', '/');
  return dir ? dir.replace(/\/$/, '') + '/' + normalized : normalized;
}

export function parentRemote(file: string) {
  const normalized = file.replaceAll('\\', '/');
  const parent = normalized.slice(0, normalized.lastIndexOf('/') + 1);
  return /^\/?(?:[a-z]:)?\/$/i.test(parent) ? parent : parent.slice(0, -1);
}

// Never pass text from terminal output to a shell. Only offer file actions for
// single paths, preserving spaces in quoted paths and explicit selections.
export function selectedPath(value: string) {
  let path = value.trim();
  if (!path || path.length > 4096 || /[\x00-\x1f\x7f]/.test(path) || path.includes('://')) return '';
  const suffix = /:\d+(?::\d+)?:?$/;
  path = path.replace(suffix, '');
  if (/^(["'`]).*\1$/.test(path)) path = path.slice(1, -1).replace(suffix, '');
  if (absoluteRemote(path) || /^(?:~|\.\.?)(?:[\\/]|$)/.test(path)) return path;
  if (/^(?:[^:<>|]+[\\/][^:<>|]*|[^:<>|]*\.[\w-]+|Dockerfile|Makefile)$/.test(path)) return path;
  return '';
}

export function terminalPath(text: string, offset: number, selection: string) {
  if (selection) return selectedPath(selection);
  const start = offset ? text.lastIndexOf('\n', offset - 1) + 1 : 0;
  const end = text.indexOf('\n', offset);
  const line = text.slice(start, end < 0 ? undefined : end);
  for (const match of line.matchAll(/"[^"]+"|'[^']+'|`[^`]+`|[^\s"'`<>()\[\]{},;]+/g)) {
    const at = start + match.index;
    if (at <= offset && offset < at + match[0].length) return selectedPath(match[0].replace(/[。，:]+$/, ''));
  }
  return '';
}

export interface Shortcuts { favorites: string[]; recent: string[] }
const shortcutKey = (scope: string) => 'nohop.directories.v1.' + scope;

export function readShortcuts(scope: string): Shortcuts {
  const paths = (items: unknown) => Array.isArray(items) ? items.filter(p => typeof p === 'string' && !!p) : [];
  try {
    const value = JSON.parse(localStorage.getItem(shortcutKey(scope)) ?? '{}');
    return { favorites: paths(value.favorites), recent: paths(value.recent).slice(0, 12) };
  } catch { return { favorites: [], recent: [] }; }
}

export function updateShortcuts(scope: string, path: string, action: 'visit' | 'star' | 'clear') {
  const value = readShortcuts(scope);
  if (action === 'visit') value.recent = [path, ...value.recent.filter(p => p !== path)].slice(0, 12);
  if (action === 'clear') value.recent = [];
  if (action === 'star') value.favorites = value.favorites.includes(path) ?
    value.favorites.filter(p => p !== path) : [path, ...value.favorites];
  localStorage.setItem(shortcutKey(scope), JSON.stringify(value));
  return value;
}
