import { describe, expect, it, vi } from 'vitest';
import { connectionLog, diagnosticText } from './diagnostics';
import { fields, fillTemplate, safeDraft } from './command-templates';
import { fuzzyMatch } from './palette';
import { adaptEffects, observeTraffic, readProfile, defaultProfile } from './visual-profile';
import { changeLayout, paneGeometry, resizePair, restorePanes, selectPane, singlePane, type PaneView } from './panes';

function geometry(view: PaneView) {
  return paneGeometry(view.root);
}
const pair = selectPane(changeLayout(singlePane('left'), 'columns'), 'right');
describe('resizable splits', () => {
  it('preserves pane identity for pending opens and proportions across selection and restore', () => {
    const resized = resizePair(pair, geometry(pair).handles[0], .65);
    const next = selectPane(resized, 'new', 1);
    expect(geometry(next).boxes[0].width).toBeCloseTo(.65);
    expect(geometry(next).cols).toBe(2);
    expect(geometry(pair).boxes[0].width).toBe(.5);
    if ('children' in resized.root && 'children' in pair.root) expect(resized.root.children[1]).toBe(pair.root.children[1]);
    expect(restorePanes(next, 'new', new Map([['left','left'],['new','new']]))).toEqual(next);
  });
  it('only resizes adjacent panes and supports nested rows', () => {
    const three = changeLayout(pair, 'columns');
    const next = resizePair(three, geometry(three).handles[1], .6);
    expect(geometry(next).boxes[0].width).toBeCloseTo(1 / 3);
    expect(geometry(next).boxes[1].width).toBeCloseTo(.4);
    const nested = changeLayout(next, 'rows');
    const rows = geometry(nested).handles.find(d => d.horizontal)!;
    const boxes = geometry(resizePair(nested, rows, .45)).boxes;
    expect(boxes[3].height).toBeCloseTo(.55);
    expect(boxes[1].width).toBeCloseTo(.4);
  });
  it('can customize a grid with an uneven last row', () => {
    const grid = changeLayout(changeLayout(pair, 'rows'), 'grid');
    const { handles, boxes } = geometry(grid);
    expect(boxes[2].width).toBe(1);
    const next = resizePair(grid, handles.find(d => d.horizontal)!, .6);
    expect(geometry(next).boxes.map(p => p.height)).toEqual([.6,.6,.4]);
  });
  it.each([[0,1],[-1,1],[NaN,1],[1],[1,Infinity]])('discards corrupt layout sizes (%s)', (...sizes) => {
    const view = restorePanes({ ...pair, root: { ...pair.root, sizes } }, 'left', new Map([['left','left'],['right','right']]));
    expect(geometry(view).boxes[0].width).toBe(.5);
  });
});

describe('session actions', () => {
  it('filters actions by ordered characters and case-insensitive names', () => {
    expect(fuzzyMatch('打开文件管理 SFTP','打文 ftp')).toBe(true);
    expect(fuzzyMatch('切换黑暗模式','暗黑')).toBe(false);
  });
  it('inserts parameter values literally without re-expanding or interpreting replacement tokens', () => {
    const text = 'echo {{名字}} {{名字}}\necho {{__proto__}}';
    expect(fields(text)).toEqual(['名字','__proto__']);
    expect(fillTemplate(text, new Map([['名字','$&'],['__proto__','{{名字}}']]))).toBe('echo $& $&\necho {{名字}}');
    expect(safeDraft('abc\n测试')).toBe(true);
    expect(safeDraft('a\x1b[201~')).toBe(false);
    expect(safeDraft('test\r')).toBe(false);
  });
  it('isolates retries and exports only a classified diagnostic without raw remote text', () => {
    const host = { host:'private.host', alias:'private', port:22, connectionId:'id', authMethod:'auto' as const, username:'private-user', password:'secret' };
    connectionLog.clear();
    connectionLog.record(host, 'SSH 握手', 'timeout: private.host private-user secret');
    const [entry] = connectionLog.snapshot();
    expect(diagnosticText(entry)).toContain('连接超时');
    expect(diagnosticText(entry)).not.toMatch(/private|secret/);
    expect(JSON.stringify(entry)).not.toContain('password');
    connectionLog.record(host, '资源采样', '采样通道提前关闭 private.host');
    expect(diagnosticText(connectionLog.snapshot()[0])).toContain('采样通道中断');
    expect(diagnosticText(connectionLog.snapshot()[0])).not.toContain('private');
    expect(connectionLog.record({ ...host, alias:'another' }, '已连接')).toBe(false);
    expect(connectionLog.record(host, '已连接')).toBe(true);
    expect(connectionLog.snapshot()[0].retries).toBe(1);
    for (let i=0;i<60;i++) connectionLog.record(host,'SSH 握手','off');
    expect(connectionLog.snapshot().length).toBe(50);
    connectionLog.clear();
  });
  it('rejects invalid settings from device storage', () => {
    vi.stubGlobal('localStorage', { getItem: () => '{"theme":"constructor","motion":-1,"radius":200,"accent":"url(untrusted)"}' });
    try { expect(readProfile()).toEqual(defaultProfile); }
    finally { vi.unstubAllGlobals(); }
  });
  it('temporarily pauses motion for high output without requesting frames while idle', () => {
    vi.useFakeTimers();
    const root = { setAttribute:vi.fn(), removeAttribute:vi.fn() };
    vi.stubGlobal('document', { documentElement:root, addEventListener:vi.fn(), removeEventListener:vi.fn() });
    vi.stubGlobal('window',globalThis);
    vi.stubGlobal('requestAnimationFrame',vi.fn());
    vi.stubGlobal('cancelAnimationFrame',vi.fn());
    try {
      const stop = adaptEffects();
      observeTraffic(130000);
      expect(root.setAttribute).not.toHaveBeenCalled();
      observeTraffic(32768);
      expect(root.setAttribute).toHaveBeenCalledWith('data-busy','');
      vi.advanceTimersByTime(1900);
      expect(root.removeAttribute).toHaveBeenCalledWith('data-busy');
      expect(requestAnimationFrame).not.toHaveBeenCalled();
      stop();
    } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
  });
});
