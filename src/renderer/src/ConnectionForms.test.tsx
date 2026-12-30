import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SSHKeyInfo } from '../../shared/contracts';
import { AddHost, ConfigEditor, QuickConnect } from './ConnectionForms';

const keys: SSHKeyInfo[] = [{
  name: 'work', path: '~/.ssh/work', algorithm: 'ED25519', isDefault: true,
  encrypted: true, publicKey: '', fingerprint: '',
}];

describe('quick SSH connection', () => {
  const actions = { close: vi.fn(), connect: vi.fn(), refreshKeys: vi.fn() };

  it('starts in command mode with an optional key, preserving the manual form defaults', () => {
    const html = renderToStaticMarkup(<QuickConnect {...actions} keys={keys} busy={false} message=""/>);
    expect(html).toContain('aria-label="临时链接"');
    expect(html).toContain('aria-pressed="true">SSH 命令');
    expect(html).toContain('<fieldset class="host-form">');
    expect(html).toContain('name="command"');
    expect(html).toContain('使用本机密钥（可选）');
    expect(html).toContain('<fieldset hidden="" disabled="">');
    expect(html).toContain('主机地址');
    expect(html).toContain('用户名');
    expect(html).toMatch(/<input[^>]*name="port"[^>]*value="22"/);
    expect(html).toContain('min="1"');
    expect(html).toContain('max="65535"');
    expect(html).toMatch(/<option[^>]*value="password"[^>]*selected/);
    for (const option of ['自动（密钥或密码）', '私钥', 'SSH Agent']) expect(html).toContain(option);
    expect(html).toContain('留空则连接时询问');
    expect(html).not.toContain('选择私钥文件');
  });

  it('announces the connection status and disables repeated submission', () => {
    const html = renderToStaticMarkup(<QuickConnect {...actions} keys={[]} busy message="等待服务器响应"/>);
    expect(html).toContain('role="status">等待服务器响应');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>连接中…/);
  });
});

describe('add SSH host', () => {
  it('offers save-only and save-and-connect directly on the first launch', () => {
    const html = renderToStaticMarkup(<AddHost keys={[]} saved={vi.fn()}/>);
    expect(html).not.toContain('<dialog');
    expect(html).toContain('仅保存');
    expect(html).toContain('保存并连接');
  });

  it('explains the multi-hop syntax and offers saving in a dialog', () => {
    const html = renderToStaticMarkup(<AddHost keys={[]} close={vi.fn()} saved={vi.fn()}/>);
    expect(html).toContain('aria-label="添加 SSH 主机"');
    expect(html).toContain('SSH 命令');
    expect(html).toContain('主机别名');
    expect(html).toContain('-J gateway,bastion');
    expect(html).toContain('~/.ssh/config');
    expect(html).toContain('保存并连接');
    expect(html).not.toContain('使用本机密钥');
  });

  it('offers saved keys with a default marker when available', () => {
    const html = renderToStaticMarkup(<AddHost keys={keys} close={vi.fn()} saved={vi.fn()}/>);
    expect(html).toContain('使用本机密钥（可选）');
    expect(html).toContain('自动尝试默认密钥或密码');
    expect(html).toContain('<option value="~/.ssh/work">work（默认） · ED25519</option>');
  });
});

describe('SSH config editor', () => {
  it('shows the unchanged main file with Include instructions and save disabled', () => {
    const original = 'Include config.d/*\nHost dev\n  ProxyJump first,second\n';
    const html = renderToStaticMarkup(<ConfigEditor original={original} close={vi.fn()} saved={vi.fn()}/>);
    expect(html).toContain('aria-label="SSH 配置文件"');
    expect(html).toContain('~/.ssh/config');
    expect(html).toContain('Include 引用的文件保持原样');
    expect(html).toContain('>' + original + '</textarea>');
    const save = html.match(/<button\b.*?<\/button>/gs)?.find(button => button.includes('保存配置'));
    expect(save).toMatch(/^<button[^>]*disabled/);
    expect(html).not.toContain('未保存');
    expect(html).not.toContain('放弃修改');
  });
});
