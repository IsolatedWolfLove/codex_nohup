import { describe, expect, it, vi } from 'vitest';
import { bindTerminalGraphics } from './terminal-graphics';

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    dispose = vi.fn();
    lose = () => {};
    onContextLoss(listener: () => void) { this.lose = listener; }
  },
}));

describe('terminal graphics lifecycle', () => {
  it('releases hidden views and ignores a lost context from a replaced renderer', () => {
    let visible = true;
    const terminal = { loadAddon: vi.fn() };
    const fit = vi.fn();
    const graphics = bindTerminalGraphics(terminal, () => visible, fit);
    graphics.update('webgl');
    graphics.update('webgl');
    expect(terminal.loadAddon).toHaveBeenCalledOnce();
    const first = terminal.loadAddon.mock.calls[0][0];
    visible = false;
    graphics.update('webgl');
    expect(first.dispose).toHaveBeenCalledOnce();
    visible = true;
    graphics.update('webgl');
    const replacement = terminal.loadAddon.mock.calls[1][0];
    first.lose();
    expect(fit).not.toHaveBeenCalled();
    expect(replacement.dispose).not.toHaveBeenCalled();
    replacement.lose();
    expect(fit).toHaveBeenCalledOnce();
    expect(replacement.dispose).toHaveBeenCalledOnce();
    graphics.update('webgl');
    expect(terminal.loadAddon).toHaveBeenCalledTimes(2);
    graphics.update('dom');
    graphics.update('webgl');
    expect(terminal.loadAddon).toHaveBeenCalledTimes(3);
    graphics.dispose();
    expect(terminal.loadAddon.mock.calls[2][0].dispose).toHaveBeenCalledOnce();
  });

  it('falls back to DOM when loading WebGL fails', () => {
    const terminal = { loadAddon: vi.fn(() => { throw Error('GPU unavailable'); }) };
    const graphics = bindTerminalGraphics(terminal, () => true, vi.fn());
    graphics.update('webgl');
    graphics.update('webgl');
    expect(terminal.loadAddon).toHaveBeenCalledOnce();
    graphics.dispose();
  });
});
