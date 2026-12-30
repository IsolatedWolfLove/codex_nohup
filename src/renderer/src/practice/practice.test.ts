import { afterEach, describe, expect, it, vi } from 'vitest';
import { chapter, titles } from '../guide/chapters';
import { guideKey, readProgress, savePosition, skipAll } from '../guide/progress';
import { workspaceKey } from '../workspace';
import { createPractice } from './adapter';
import { exampleFields, hostInput, MemoryStorage, rule } from './scenario';
import { attachment, dev, Files, home, Shell, web } from './shell';

afterEach(() => { vi.useRealTimers(); });

describe('guide progress', () => {
  it('welcomes a new profile only once and leaves an existing workspace alone', () => {
    const storage = new MemoryStorage();
    expect(readProgress(storage).welcome).toBe(true);
    storage.setItem(workspaceKey, '{}');
    expect(readProgress(storage).welcome).toBe(false);
    storage.removeItem(workspaceKey);
    storage.setItem(guideKey, '{}');
    expect(readProgress(storage).welcome).toBe(false);
    storage.setItem(guideKey, 'broken');
    expect(readProgress(storage)).toEqual({ welcome: false, progress: {} });
  });

  it('persists only the step and mode, and preserves completed chapters on skip all', () => {
    const storage = new MemoryStorage();
    const position = { id: 2, index: 4, course: true, real: false, privateKey: 'secret' };
    const progress = savePosition({}, position, 'learning');
    expect(JSON.stringify(progress)).not.toContain('secret');
    storage.setItem(guideKey, JSON.stringify({ ...progress, 99: position, 1: { ...position, status: 'done' } }));
    const saved = readProgress(storage).progress;
    expect(saved[2]).toEqual({ index: 4, course: true, real: false, status: 'learning' });
    expect(saved[1]).not.toHaveProperty('privateKey');
    const skipped = skipAll(saved);
    expect(Object.keys(skipped)).toHaveLength(12);
    expect(skipped[1].status).toBe('done');
    expect(skipped[2].status).toBe('skipped');
    expect(skipped[12].status).toBe('skipped');
  });

  it('can rebuild every sample checkpoint independently, with distinct live instructions', () => {
    expect(titles).toHaveLength(12);
    titles.forEach((_, index) => {
      const id = index + 1;
      const live = chapter(id, true);
      expect(live.steps.some(step => ['pid', 'loss'].includes(step.check ?? ''))).toBe(false);
      const { steps } = chapter(id);
      expect(new Set(steps.map(s => s.id)).size).toBe(steps.length);
      for (const step of steps) {
        const demo = createPractice(id, step.id, true, vi.fn());
        expect(demo.storage.getItem(guideKey)).toBeNull();
        demo.dispose();
        expect(demo.storage.length).toBe(0);
      }
    });
  });
});

describe('isolated practice environment', () => {
  it('leaves suggested commands and answers editable until Enter, including after resume', async () => {
    vi.useFakeTimers();
    const action = vi.fn();
    const demo = createPractice(6, 'codex', false, action);
    const { api } = demo;
    await api.connect(hostInput(dev));
    const { terminalId } = await api.openSession({ name: 'codex', connectionId: dev, existingOnly: true });
    await api.readyTerminalView(terminalId, 'view');
    const output = () => api.terminalSnapshot(terminalId, true);
    expect(await output()).toMatch(/\$ codex$/);
    expect(action).not.toHaveBeenCalled();
    await api.writeTerminal(terminalId, '\r');
    vi.advanceTimersByTime(2000);
    expect(await output()).toMatch(/codex › y$/);
    expect(action).not.toHaveBeenCalledWith('answered');
    await api.writeTerminal(terminalId, '\x7fn\r');
    expect(await output()).toContain('已拒绝读取');
    expect(action).toHaveBeenCalledWith('answered');
    demo.dispose();
    for (const [id, step, suffix] of [[6, 'confirm', 'codex › y'], [8, 'send', "'" + attachment + "' 请检查这份报告"]] as const) {
      const resumed = createPractice(id, step, true, vi.fn());
      await resumed.api.connect(hostInput(dev));
      const view = await resumed.api.openSession({ name: 'codex', connectionId: dev, existingOnly: true });
      expect((await resumed.api.terminalSnapshot(view.terminalId, true)).endsWith(suffix)).toBe(true);
      resumed.dispose();
    }
  });

  it('provides only the examples for the current practice chapter', () => {
    expect(exampleFields(0)).toEqual({});
    expect(exampleFields(3)).toMatchObject({ label: '构建', group: '项目', sessionSearch: 'project' });
    expect(exampleFields(4).layout).toBe('构建与日志');
    expect(exampleFields(7).correct?.('npm run buld')).toBe('npm run build');
    expect(exampleFields(9).edit?.('Status: pending')).toBe('Status: reviewed');
    expect(exampleFields(11)).toMatchObject({ key: '/example/demo_ed25519', draft: 'pwd\nls' });
    expect(exampleFields(12).shortcut).toEqual({ text: 'ls reports', enter: true });
  });

  it('replays every two-second sample missed during disconnection with the same PID', async () => {
    vi.useFakeTimers({ now: new Date(2026, 0, 1, 14, 32, 1) });
    const action = vi.fn();
    const demo = createPractice(2, 'new', false, action);
    const { api } = demo;
    const data: string[] = [];
    api.onTerminalEvent(event => { if (event.type === 'data') data.push(atob(event.data)); });
    const open = async (existingOnly: boolean) => {
      await api.connect(hostInput(dev));
      const { terminalId } = await api.openSession({ connectionId: dev, name: 'sample', existingOnly });
      await api.readyTerminalView(terminalId, 'view');
      return terminalId;
    };
    const first = await open(false);
    expect(await api.terminalSnapshot(first, true)).toMatch(/\$ \.\/monitor\.sh$/);
    expect(action).not.toHaveBeenCalledWith('sampling');
    await api.writeTerminal(first, '\r');
    vi.advanceTimersByTime(4000);
    expect(data.join('')).toContain('PID 2841    14:32:05');
    await api.disconnect(dev);
    data.length = 0;
    vi.advanceTimersByTime(8500);
    expect(data).toEqual([]);
    const second = await open(true);
    expect(second).not.toBe(first);
    expect(data.join('').match(/PID \d+ +\d+:\d+:\d+/g)).toEqual(
      ['01','03','05','07','09','11','13'].map(s => 'PID 2841    14:32:' + s));
    await api.writeTerminal(second, '\x03');
    expect(action).toHaveBeenCalledWith('interrupt');
    data.length = 0;
    vi.advanceTimersByTime(4000);
    expect(data).toEqual([]);
    demo.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shares virtual files with the shell but isolates hosts, attempts and clipboard', async () => {
    const demo = createPractice(9, 'files', false, vi.fn());
    const { api } = demo;
    await api.connect(hostInput(dev));
    await api.connect(hostInput(web));
    const path = home + '/reports/notes.txt';
    const initial = await api.previewFile(dev, path, 'preview');
    await api.saveTextFile(dev, path, initial.version!, 'edited');
    await expect(api.saveTextFile(dev, path, initial.version!, 'stale')).rejects.toThrow();
    expect((await api.previewFile(web, path, 'web')).data).toBe(initial.data);
    const { terminalId } = await api.openSession({ name: 'check', connectionId: dev });
    await api.writeTerminal(terminalId, 'cd reports\rpwd\rls\rcat notes.txt\r');
    const text = await api.terminalSnapshot(terminalId, true);
    expect(text).toContain(home + '/reports');
    expect(text).toContain('build.log');
    expect(text).toContain('edited');
    await api.clipboardSetText('local');
    await api.startPortForward(dev, rule);
    await expect(api.selectUploads(dev, home)).rejects.toThrow();
    await expect(api.importSSHKey('private', 'text', '')).rejects.toThrow();
    demo.dispose();
    const next = createPractice(9, 'files', false, vi.fn());
    await next.api.connect(hostInput(dev));
    expect((await next.api.previewFile(dev, path, 'again')).data).toBe(initial.data);
    expect(await next.api.clipboardGetText()).toBe('');
    expect(await next.api.listPortForwards(dev)).toEqual([]);
    next.dispose();
  });

  it('handles the practice shell commands and bounds output after a long suspension', () => {
    const shell = new Shell(dev, new Files(), vi.fn());
    expect(shell.input('tail reports/build.log\r')).toContain('ERROR');
    expect(shell.input('ps\r')).toContain('bash');
    expect(shell.input('unsupported\r')).toContain('练习命令');
    shell.input('clear\r');
    expect(shell.history).toBe('');
    shell.start('monitor', Date.now() - 10 * 86400000);
    expect(shell.history.match(/PID 2841/g)).toHaveLength(500);
    shell.input('\x03ls rep\x15ls reports\r');
    expect(shell.history).toContain('notes.txt');
  });
});
