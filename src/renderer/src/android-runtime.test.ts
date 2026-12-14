import { afterEach, describe, expect, it, vi } from 'vitest';

const { byName, on } = vi.hoisted(() => ({ byName: vi.fn(), on: vi.fn() }));
vi.mock('@wailsio/runtime', () => ({ Call: { ByName: byName }, Events: { On: on } }));
import { installAndroidRuntime } from './android-runtime';
import { desktop } from './desktop-api';

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('Android runtime adapter', () => {
  it('routes shared SSH calls through v3 names and preserves arguments', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { documentElement: { classList: { add: vi.fn() } } });
    installAndroidRuntime();
    byName.mockResolvedValue({ terminalId: 'server:session' });
    await desktop.writeTerminal('server:session', '\u0003');
    expect(byName).toHaveBeenCalledWith('main.App.WriteTerminal', 'server:session', '\u0003');
    await desktop.resizeTerminal('server:session', 45, 20);
    expect(byName).toHaveBeenLastCalledWith('main.App.ResizeTerminal', 'server:session', 45, 20);
  });

  it('unwraps event data and returns the native unsubscribe function', () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { documentElement: { classList: { add: vi.fn() } } });
    const unsubscribe = vi.fn();
    on.mockReturnValue(unsubscribe);
    installAndroidRuntime();
    const listener = vi.fn();
    expect(desktop.onTerminalEvent(listener)).toBe(unsubscribe);
    const payload = { type: 'data', terminalId: 'server:session', data: 'YQ==' };
    on.mock.calls[0][1]({ name: 'terminal:event', data: payload });
    expect(listener).toHaveBeenCalledExactlyOnceWith(payload);
  });

  it('keeps file picker paths in the native process', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { documentElement: { classList: { add: vi.fn() } } });
    installAndroidRuntime();
    const selected = [{ id: 'choice', name: 'report.pdf', size: 1024 }];
    byName.mockResolvedValueOnce(selected).mockResolvedValueOnce('/srv/report.pdf').mockResolvedValueOnce(undefined);
    await expect(desktop.selectTerminalFiles('host:term')).resolves.toEqual(selected);
    await expect(desktop.uploadTerminalFile('host:term', 'choice', 'request')).resolves.toBe('/srv/report.pdf');
    await desktop.releaseTerminalFiles(['choice']);
    expect(byName.mock.calls).toEqual([
      ['main.App.SelectTerminalFiles', 'host:term'],
      ['main.App.UploadTerminalFile', 'host:term', 'choice', 'request'],
      ['main.App.ReleaseTerminalFiles', ['choice']],
    ]);
  });

  it('passes only the original terminal ID and capture and transfer tokens for a photo', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { documentElement: { classList: { add: vi.fn() } } });
    installAndroidRuntime();
    byName.mockResolvedValue('/home/me/photo.jpg');
    await expect(desktop.uploadCameraPhoto('one:term', 'capture-id', 'upload-id')).resolves.toBe('/home/me/photo.jpg');
    expect(byName).toHaveBeenCalledExactlyOnceWith('main.App.UploadCameraPhoto', 'one:term', 'capture-id', 'upload-id');
  });
});
