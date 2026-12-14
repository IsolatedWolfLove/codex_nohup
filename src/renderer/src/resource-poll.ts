import type { ResourceSample } from '../../shared/contracts';
import type { DesktopApi } from '../../shared/desktop-api';

// A reopened dialog must wait for the previous SSH channel to be released.
// Wails can dispatch calls on separate goroutines, even in a single WebView.
const closing = new Map<string, Promise<void>>();

// A polling lifetime is exactly one visible dialog. Schedule from the start
// of the previous request so latency doesn't accumulate or cause a backlog.
export function pollResources(id: string, api: Pick<DesktopApi, 'sampleResources' | 'stopResources'>,
  receive: (sample: ResourceSample) => void, fail: (error: string) => void) {
  let stopped = false;
  let key = '';
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function suspend() {
    clearTimeout(timer);
    if (!key) return;
    const previous = key;
    key = '';
    if (!started) return;
    started = false;
    const done = api.stopResources(id, previous).catch(() => {});
    closing.set(id, done);
    void done.then(() => { if (closing.get(id) === done) closing.delete(id); });
  }
  async function sample(token: string) {
    if (stopped || key !== token || document.visibilityState !== 'visible') return;
    started = true;
    const start = performance.now();
    try {
      const result = await api.sampleResources(id, token);
      if (stopped || key !== token || document.visibilityState !== 'visible') return;
      receive(result);
      timer = setTimeout(() => void sample(token), Math.max(0, 1000 - (performance.now() - start)));
    } catch (e) {
      if (stopped || key !== token) return;
      stopped = true;
      suspend();
      fail(e instanceof Error ? e.message : String(e));
    }
  }
  const visible = () => {
    if (document.visibilityState !== 'visible') { suspend(); return; }
    if (key || stopped) return;
    const token = key = crypto.randomUUID();
    const pending = closing.get(id);
    if (pending) void pending.then(() => sample(token));
    else void sample(token);
  };
  document.addEventListener('visibilitychange', visible);
  window.addEventListener('pagehide', suspend);
  window.addEventListener('pageshow', visible);
  // Avoid issuing a request for StrictMode's throwaway mount.
  queueMicrotask(visible);
  return () => {
    stopped = true;
    suspend();
    document.removeEventListener('visibilitychange', visible);
    window.removeEventListener('pagehide', suspend);
    window.removeEventListener('pageshow', visible);
  };
}
