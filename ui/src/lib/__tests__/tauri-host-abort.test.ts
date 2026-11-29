import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '@/api/client';
import { initTauriFetch, HOST_CANCELLABLE_CONCURRENCY } from '../tauri';
import { runBounded } from '@/components/graph/nodeEnrichment';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function installHost() {
  let outstanding = 0;
  let peak = 0;
  const releases: (() => void)[] = [];
  const hostFetch = vi.fn(() => new Promise((resolve) => {
    outstanding++; peak = Math.max(peak, outstanding);
    releases.push(() => { outstanding--; resolve({ status: 200, body_b64: btoa('{}') }); });
  }));
  vi.stubGlobal('__HOTM_HOST__', { network: { fetch: hostFetch, sse: { connect: vi.fn() } } });
  return { hostFetch, releases, state: () => ({ outstanding, peak }) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('host adapter fetch cancellation', () => {
  it('rejects promptly with AbortError and keeps the budget until the host call settles', async () => {
    const host = installHost();
    await initTauriFetch();
    const client = createApiClient('/api/v1');
    const get = (n: number, signal: AbortSignal) => client.get(`/notes/${n}`, undefined, undefined, signal);

    const first = new AbortController();
    const oldPool = runBounded([0, 1, 2, 3], (n, _i, s) => get(n, s), { signal: first.signal });
    const oldRejected = expect(oldPool).rejects.toMatchObject({ name: 'EnrichmentAbortedError' });
    await tick();
    expect(host.state().outstanding).toBe(HOST_CANCELLABLE_CONCURRENCY);
    first.abort();
    await oldRejected;

    // Replacement load: physical calls are still outstanding, so none may start yet.
    const newPool = runBounded([4, 5, 6, 7], (n, _i, s) => get(n, s));
    await tick();
    expect(host.hostFetch).toHaveBeenCalledTimes(4);
    expect(host.state().outstanding).toBe(4);

    // Releasing the orphaned host calls admits the replacements.
    host.releases.splice(0).forEach((r) => r());
    await tick();
    expect(host.hostFetch).toHaveBeenCalledTimes(8);
    host.releases.splice(0).forEach((r) => r());
    await newPool;
    await tick();
    expect(host.state()).toEqual({ outstanding: 0, peak: 4 });
  });

  it('rejects an already-aborted request without calling the host', async () => {
    const host = installHost();
    await initTauriFetch();
    const controller = new AbortController(); controller.abort();
    await expect(createApiClient('/api/v1').get('/notes/1', undefined, undefined, controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(host.hostFetch).not.toHaveBeenCalled();
  });

  it('does not budget or delay requests without a signal', async () => {
    const host = installHost();
    await initTauriFetch();
    const client = createApiClient('/api/v1');
    const calls = Array.from({ length: 6 }, (_, i) => client.get(`/notes/${i}`));
    await tick();
    expect(host.hostFetch).toHaveBeenCalledTimes(6);
    host.releases.splice(0).forEach((r) => r());
    await Promise.all(calls);
  });
});
