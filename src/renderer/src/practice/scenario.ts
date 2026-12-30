import type { ConnectInput, PortForwardInput } from '../../../shared/contracts';
import { workspaceKey, type SavedTab } from '../workspace';
import { singlePane, type PaneView } from '../panes';
import { defaultShortcuts, shortcutStorageKey } from '../mobile-shortcuts';
import { Files, Shell, attachment, dev, home, monitorCommand, question, web } from './shell';

// Never hydrate a practice workspace from the device. Restarting a lesson
// creates a fresh store and reconstitutes only the sample state for its step.
export class MemoryStorage {
  private items = new Map<string, string>();
  get length() { return this.items.size; }
  key(i: number) { return [...this.items.keys()][i] ?? null; }
  getItem(key: string) { return this.items.get(key) ?? null; }
  setItem(key: string, value: string) { this.items.set(key, String(value)); }
  removeItem(key: string) { this.items.delete(key); }
  clear() { this.items.clear(); }
}
export const hostInput = (alias: string): ConnectInput =>
  ({ connectionId: alias, alias, host: alias, port: 22, username: 'demo', authMethod: 'auto' });
export const rule: PortForwardInput = { direction: 'local', listenHost: '127.0.0.1', listenPort: 8080, targetHost: '127.0.0.1', targetPort: 80 };

export const sampleKey = '/example/demo_ed25519';
const command = 'ssh demo@' + dev;
const layout = '构建与日志';
const label = '构建';

// Defaults, never submissions. Components initialize their normal editable
// state once so a re-render or a change in orientation preserves edits.
export function exampleFields(chapter: number) {
  switch (chapter) {
    case 1: return { command, alias: dev, hostSearch: 'dev' };
    case 3: return { label, group: '项目', sessionSearch: 'project' };
    case 4: return { layout };
    case 7: return { correct: (value: string) => value.replace('npm run buld', 'npm run build') };
    case 8: return { question };
    case 9: return { edit: (value: string) => value.replace('Status: pending', 'Status: reviewed') };
    case 11: return { command, key: sampleKey, draft: 'pwd\nls' };
    case 12: return { shortcut: { text: 'ls reports', enter: true } };
    default: return {};
  }
}

export function scenario(chapter: number, step: string, vertical: boolean, action: (value: string) => void) {
  const storage = new MemoryStorage();
  // A tap can submit a prefilled line even with the software keyboard closed.
  if ([2, 6, 8].includes(chapter)) storage.setItem(shortcutStorageKey, JSON.stringify([
    { ...defaultShortcuts[0], id: 'enter', label: '回车', key: 'Enter' }, ...defaultShortcuts,
  ]));
  const at = (...ids: string[]) => ids.includes(step);
  const files = new Map([[dev, new Files()], [web, new Files()]]);
  const sessions = new Map<string, Map<string, Shell>>([[dev, new Map()], [web, new Map()]]);
  const tabs: SavedTab[] = [];
  const servers = new Set<string>();
  const open = (host: string, name: string, detached = false) => {
    const shell = new Shell(host, files.get(host)!, action);
    sessions.get(host)!.set(name, shell);
    if (!detached) {
      servers.add(host);
      tabs.push({ key: name, connectionId: host, name, cwd: home });
    }
    return shell;
  };
  let view: PaneView | undefined;
  switch (chapter) {
    case 1:
      if (at('connect', 'trust')) storage.setItem('nohop.pinnedHosts', JSON.stringify([dev]));
      break;
    case 2: {
      if (!at('reconnect')) servers.add(dev);
      if (at('new', 'create')) break;
      const shell = open(dev, 'nohop-work', at('reconnect', 'attach'));
      if (at('monitor')) shell.line = monitorCommand;
      else shell.start('monitor', Date.now() - 8000);
      break;
    }
    case 3:
      open(dev, 'project-build'); open(dev, 'project-api'); open(dev, 'project-test', true);
      if (!at('rename', 'label')) tabs[0].label = label;
      break;
    case 4: {
      open(dev, 'build').start('build', Date.now() - 8000);
      open(web, 'requests').start('requests', Date.now() - 8000);
      view = { root: { axis: vertical ? 'rows' : 'columns', children: tabs.map(({ key }, id) => ({ key, id })),
        sizes: at('resize') ? [1, 1] : [6, 4] }, focus: 0 };
      if (at('close', 'remove', 'restore')) {
        storage.setItem('nohop.layouts.v1', JSON.stringify([{ name: layout, at: Date.now(),
          saved: { servers: [...servers].map(hostInput), tabs, view, active: 'build', selected: dev } }]));
      }
      if (at('restore')) view = singlePane('build');
      break;
    }
    case 5:
      if (!at('timeout', 'retry')) open(web, 'diagnostics');
      break;
    case 6: {
      const shell = open(dev, 'codex');
      storage.setItem('nohop.ai.settings.v1', JSON.stringify({ background: false }));
      if (at('codex')) shell.line = 'codex';
      else {
        shell.seedCodex(true);
        if (at('feed', 'records', 'review')) shell.phase = 'done';
        else shell.line = 'y';
      }
      break;
    }
    case 7: open(dev, 'project-build').seedBuild(); break;
    case 8: {
      const shell = open(dev, 'codex');
      shell.seedCodex();
      if (at('send')) { shell.files.save(attachment, 'Build 24'); shell.line = "'" + attachment + "' " + question; }
      break;
    }
    case 9: {
      const shell = open(dev, 'sftp');
      if (!at('files', 'dir')) shell.cwd = home + '/reports';
      if (at('resume', 'ready')) {
        storage.setItem('nohop.transfers.v1', JSON.stringify([{ id: 'practice-download', path: home + '/reports/notes.txt',
          kind: 'download', staged: at('ready'), server: { id: dev, name: dev, scope: JSON.stringify([dev, dev, 22, 'demo']) } }]));
      }
      break;
    }
    case 10:
      open(web, 'http');
      if (at('loss', 'return', 'stop')) storage.setItem('nohop.forwards.v2.' + web, JSON.stringify([rule]));
      break;
    case 11: {
      const shell = open(dev, 'project-mobile', at('keys', 'inspect', 'quick', 'auth', 'session'));
      if (at('session')) servers.add(dev);
      shell.input('ls reports\r');
      if (at('clear')) shell.line = 'ls reports';
      break;
    }
    case 12: {
      const shell = open(dev, 'reports');
      if (at('tools', 'ctrl', 'add', 'press')) shell.line = 'ls rep';
      if (!at('tools', 'ctrl', 'add')) {
        const shortcuts = [...defaultShortcuts, { ...defaultShortcuts[0], id: 'ctrl-u', key: 'u', ctrl: true, label: 'Ctrl+U' }];
        if (at('run', 'review')) shortcuts.push({ ...defaultShortcuts[0], id: 'reports', kind: 'text', text: 'ls reports', enter: true, label: 'ls reports' });
        storage.setItem(shortcutStorageKey, JSON.stringify(shortcuts));
      }
      if (at('review')) shell.input('ls reports\r');
      break;
    }
  }
  if (servers.size) storage.setItem(workspaceKey, JSON.stringify({
    servers: [...servers].map(hostInput), tabs, view, active: tabs[0]?.key, selected: [...servers][0],
  }));
  return { storage, files, sessions };
}
