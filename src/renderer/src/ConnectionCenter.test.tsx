import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConnectionCenter } from './ConnectionCenter';

const actions = {
  onHost: vi.fn(), onLocal: vi.fn(), onEdit: vi.fn(), onManual: vi.fn(), onAdd: vi.fn(),
};
const hosts = [{ alias: 'dev', host: 'example.org', user: 'test', port: 2222 }];

describe('connection center', () => {
  it('shows a local entry and searchable SSH addresses on desktop', () => {
    const html = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={hosts} message=""/>);
    expect(html).toContain('本机终端');
    expect(html).toContain('搜索 SSH 主机');
    expect(html).toContain('test@example.org:2222');
    expect(html).not.toContain('密钥管理');
  });
  it('keeps local terminals out of the Android entry screen', () => {
    const html = renderToStaticMarkup(<ConnectionCenter {...actions} busy={false} hosts={[]} message="" onKeys={vi.fn()}/>);
    expect(html).toContain('密钥管理');
    expect(html).not.toContain('本机终端');
    expect(html).not.toContain('搜索 SSH 主机');
    expect(html).toContain('还没有 SSH 主机');
    expect(html).toContain('快速连接');
  });
});
