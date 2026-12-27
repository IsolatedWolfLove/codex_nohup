import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SSHHost } from '../../shared/contracts';
import { ConnectionCenter, visibleHosts } from './ConnectionCenter';

const actions = {
  onHost: vi.fn(), onLocal: vi.fn(), onEdit: vi.fn(), onManual: vi.fn(), onAdd: vi.fn(),
};
const hosts = [{ alias: 'dev', host: 'example.org', user: 'test', port: 2222 }];
const routed: SSHHost[] = [
  ...hosts,
  { alias: 'west', host: '2001:db8::7', user: 'deploy', port: 2200, proxyJump: 'gateway,bastion' },
  { alias: 'east', host: '[2001:db8::8]', port: 22, proxyJump: 'NONE' },
  { alias: 'build', host: 'build.example.org', port: 22, proxyJump: 'gateway' },
];

afterEach(() => vi.unstubAllGlobals());

describe('SSH host filtering', () => {
  it('moves pinned hosts ahead of others while retaining config order within both groups', () => {
    const pins = new Set(['build', 'removed', 'west']);
    expect(visibleHosts(routed, '', pins).map(h => h.alias)).toEqual(['west', 'build', 'dev', 'east']);
    expect(visibleHosts(routed, 'example.org', pins).map(h => h.alias)).toEqual(['build', 'dev']);
    expect(routed.map(h => h.alias)).toEqual(['dev', 'west', 'east', 'build']);
  });

  it('combines pin filtering with text search and ignores aliases removed from the config', () => {
    const pins = new Set(['west', 'build', 'deleted']);
    expect(visibleHosts(routed, 'gateway', pins, true).map(h => h.alias)).toEqual(['west', 'build']);
    expect(visibleHosts(routed, 'bastion', pins, true)).toEqual([routed[1]]);
    expect(visibleHosts(routed, 'test', pins, true)).toEqual([]);
    expect(visibleHosts(routed, '', new Set(), true)).toEqual([]);
  });

  it('matches any jump in a chain but treats ProxyJump none as direct', () => {
    expect(visibleHosts(routed, '  GATEWAY ', new Set()).map(h => h.alias)).toEqual(['west', 'build']);
    expect(visibleHosts(routed, 'Bastion', new Set()).map(h => h.alias)).toEqual(['west']);
    expect(visibleHosts(routed, 'none', new Set())).toEqual([]);
  });

  it('searches by alias, user, port, raw IPv6 address and bracketed endpoint', () => {
    for (const query of ['WEST', 'DEPLOY', '2200', '2001:db8::7', 'deploy@[2001:db8::7]:2200']) {
      expect(visibleHosts(routed, query, new Set())).toEqual([routed[1]]);
    }
  });
});

describe('connection center', () => {
  it('reports only the first hop for routed hosts and never disables a live connection', () => {
    const reachability = new Map([['dev', { latencyMs: 0, issue: '连接超时' }], ['west', { latencyMs: 12 }]]);
    const html = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={routed} message=""
      connectedAliases={new Set(['dev'])} reachability={reachability}/>);
    expect(html).toContain('首跳 12 ms');
    expect(html).toContain('已连接');
    expect(html).not.toContain('连接超时');
    expect(html).not.toContain('offline');
  });
  it('shows a local entry and searchable SSH addresses on desktop', () => {
    const html = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={hosts} message=""/>);
    expect(html).toContain('本机终端');
    expect(html).toContain('搜索 SSH 主机');
    expect(html).toContain('test@example.org:2222');
    expect(html).not.toContain('密钥管理');
  });
  it('marks active aliases case-insensitively and provides refresh and filter controls', () => {
    const html = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={routed.map(h => ({ ...h, alias: h.alias.toUpperCase() }))}
      connectedAliases={new Set(['dev'])} message="" onReload={vi.fn()}/>);
    expect(html).toContain('刷新 SSH 主机');
    expect(html).toContain('仅看置顶');
    expect(html.match(/已连接/g)).toHaveLength(1);
  });
  it('keeps the progress list for connections without a visible card', () => {
    const pending = ['ssh:dev', 'manual:1', 'local'].map(key => ({ id: key, key, label: key, cancel: vi.fn() }));
    const html = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={hosts} message="" pending={pending}/>);
    expect(html).toMatch(/class="cancel-host"[^>]*aria-label="取消连接 dev"/);
    expect(html).not.toContain('正在连接 ssh:dev');
    expect(html).toContain('正在连接 manual:1');
    expect(html).toContain('正在连接 local');
    expect(html.match(/aria-label="取消连接 /g)).toHaveLength(3);
  });

  it('keeps local terminals out of the Android entry screen', () => {
    const html = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={[]} message="" onKeys={vi.fn()}/>);
    expect(html).toContain('密钥管理');
    expect(html).not.toContain('本机终端');
    expect(html).not.toContain('搜索 SSH 主机');
    expect(html).toContain('还没有 SSH 主机');
    expect(html).toContain('快速连接');
  });
  it('shows a jump chain in order and brackets IPv6 addresses exactly once', () => {
    const html = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={routed} message=""/>);
    expect(html).toContain('<code>deploy@[2001:db8::7]:2200</code>');
    expect(html).toContain('<code>[2001:db8::8]:22</code>');
    expect(html).toContain('经 gateway → bastion');
    expect(html).not.toContain('经 NONE');
    expect(html).toContain('直连');
  });
  it('restores list view, pin state and ordering from this device', () => {
    const saved = new Map([['nohop.hostView', 'list'], ['nohop.pinnedHosts', '["east"]']]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null });
    const html = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={routed} message=""/>);
    expect(html).toContain('<ul class="host-list">');
    expect(html).toContain('aria-label="取消置顶 east" aria-pressed="true"');
    expect(html).toContain('aria-label="置顶 dev" aria-pressed="false"');
    expect(html).toMatch(/<strong>east<\/strong>.*?<strong>dev<\/strong>/s);
  });
  it('falls back to the grid if device storage is unavailable', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw Error('unavailable'); } });
    const html = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={hosts} message=""/>);
    expect(html).toContain('<ul class="host-grid">');
    expect(html).toContain('置顶 dev');
  });
  it('waits for SSH config before suggesting the first host', () => {
    const empty = <ConnectionCenter {...actions} busy={false} hosts={[]} message=""/>;
    const loading = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={[]} message="" loading/>);
    expect(loading).toContain('正在读取 SSH 配置');
    expect(loading).not.toContain('还没有 SSH 主机');
    expect(loading).not.toContain('添加第一台主机');
    const html = renderToStaticMarkup(empty);
    expect(html).toContain('添加第一台主机');
    expect(html).not.toContain('正在读取 SSH 配置');
    expect(html).not.toContain('主机视图');
  });
  it('shows a recovery action instead of an empty list when an include is broken', () => {
    const html = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={[]} message=""
      configError="Include 循环引用" onReload={vi.fn()}/>);
    expect(html).toContain('role="alert">Include 循环引用');
    expect(html).toContain('重新读取');
    expect(html).toContain('编辑配置');
    expect(html).not.toContain('添加第一台主机');
  });
});
