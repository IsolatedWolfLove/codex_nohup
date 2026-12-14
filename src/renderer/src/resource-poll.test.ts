import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResourceSample } from '../../shared/contracts';
import { pollResources } from './resource-poll';

describe('resource monitor lifetime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('window', new EventTarget());
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('only samples a visible panel, once per second, with no background polling', async () => {
    const api = { sampleResources: vi.fn().mockResolvedValue({}), stopResources: vi.fn().mockResolvedValue(undefined) };
    const abandoned = pollResources('server', api, vi.fn(), vi.fn());
    abandoned();
    await vi.advanceTimersByTimeAsync(10000);
    expect(api.sampleResources).not.toHaveBeenCalled();
    const stop = pollResources('server', api, vi.fn(), vi.fn());
    await vi.advanceTimersByTimeAsync(2999);
    expect(api.sampleResources).toHaveBeenCalledTimes(3);
    const firstKey = api.sampleResources.mock.calls[0][1];
    Object.assign(document, { visibilityState: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(api.stopResources).toHaveBeenCalledWith('server', firstKey);
    await vi.advanceTimersByTimeAsync(10000);
    expect(api.sampleResources).toHaveBeenCalledTimes(3);
    Object.assign(document, { visibilityState: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(1050);
    expect(api.sampleResources).toHaveBeenCalledTimes(5);
    expect(api.sampleResources.mock.calls[4][1]).not.toBe(firstKey);
    stop();
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(60000);
    expect(api.stopResources).toHaveBeenCalledTimes(2);
    expect(api.sampleResources).toHaveBeenCalledTimes(5);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does not overlap slow requests or process a late sample after closing', async () => {
    let resolve!: (sample: ResourceSample) => void;
    const sampleResources = vi.fn(() => new Promise<ResourceSample>(r => { resolve = r; }));
    const api = { sampleResources, stopResources: vi.fn().mockResolvedValue(undefined) };
    const receive = vi.fn();
    const stop = pollResources('host', api, receive, vi.fn());
    await vi.advanceTimersByTimeAsync(9000);
    expect(api.sampleResources).toHaveBeenCalledTimes(1);
    stop();
    resolve({} as ResourceSample);
    await vi.advanceTimersByTimeAsync(9000);
    expect(api.sampleResources).toHaveBeenCalledTimes(1);
    expect(receive).not.toHaveBeenCalled();
    expect(api.stopResources).toHaveBeenCalledOnce();
  });
  it('handles rapid close and reopen without racing the previous channel or resurrecting a closed dialog', async () => {
    let release!: () => void;
    const api = { sampleResources: vi.fn().mockResolvedValue({}),
      stopResources: vi.fn().mockImplementationOnce(() => new Promise<void>(r => { release = r; })).mockResolvedValue(undefined) };
    const open = () => pollResources('same', api, vi.fn(), vi.fn());
    const first = open();
    await vi.advanceTimersByTimeAsync(20);
    first();
    const second = open();
    await vi.advanceTimersByTimeAsync(20);
    second();
    const third = open();
    await vi.advanceTimersByTimeAsync(20);
    expect(api.sampleResources).toHaveBeenCalledOnce();
    expect(api.stopResources).toHaveBeenCalledOnce();
    release();
    await vi.advanceTimersByTimeAsync(200);
    expect(api.sampleResources).toHaveBeenCalledTimes(2);
    third();
    await vi.advanceTimersByTimeAsync(3000);
    expect(api.sampleResources).toHaveBeenCalledTimes(2);
    expect(api.stopResources).toHaveBeenCalledTimes(2);
  });
  it('stops on failure rather than repeatedly opening SSH sessions', async () => {
    const api = { sampleResources: vi.fn().mockRejectedValue(new Error('offline')), stopResources: vi.fn().mockResolvedValue(undefined) };
    const fail = vi.fn();
    const stop = pollResources('host', api, vi.fn(), fail);
    await vi.advanceTimersByTimeAsync(60000);
    expect(fail).toHaveBeenCalledWith('offline');
    expect(api.sampleResources).toHaveBeenCalledOnce();
    expect(api.stopResources).toHaveBeenCalledOnce();
    stop();
  });
});
