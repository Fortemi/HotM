import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '@/api/client';
import { initTauriFetch, getTauriFetch, markHostBudgeted, HOST_CANCELLABLE_CONCURRENCY } from '../tauri';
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

describe('host adapter fetch: abort between slot acquisition and dispatch', () => {
  const ok = { status: 200, body_b64: btoa('{}') };
  async function install() {
    const calls: Array<{ url: string; resolve: (v: unknown) => void }> = [];
    const host = vi.fn((args: { url: string }) =>
      new Promise((resolve) => calls.push({ url: args.url, resolve })));
    vi.stubGlobal('__HOTM_HOST__', { network: { fetch: host, sse: { connect: vi.fn() } } });
    await initTauriFetch();
    return { host, calls, fetch: getTauriFetch() };
  }
  const raw = (fetch: typeof globalThis.fetch, url: string, c = new AbortController()) =>
    fetch(url, { signal: markHostBudgeted(c.signal) }).then((v) => v, (e) => e);

  it('does not dispatch a request aborted during immediate slot acquisition', async () => {
    const h = await install();
    const c = new AbortController();
    const p = createApiClient('/api/v1').get('/notes/x', undefined, undefined, c.signal).catch((e) => e);
    c.abort();
    await expect(p).resolves.toMatchObject({ name: 'AbortError' });
    expect(h.host).not.toHaveBeenCalled();
    // The returned slot is reusable: four new requests all reach the host.
    const next = Array.from({ length: 4 }, (_, i) => raw(h.fetch, `/next/${i}`));
    await tick();
    expect(h.host).toHaveBeenCalledTimes(4);
    h.calls.splice(0).forEach((call) => call.resolve(ok));
    await Promise.all(next);
  });

  it('does not dispatch a queued request aborted between grant and continuation', async () => {
    const h = await install();
    const held = Array.from({ length: 4 }, (_, i) => raw(h.fetch, `/held/${i}`));
    await tick();
    const c = new AbortController();
    const queued = raw(h.fetch, '/cancelled', c);
    await tick();
    h.calls.shift()!.resolve(ok);
    queueMicrotask(() => c.abort());
    await expect(queued).resolves.toMatchObject({ name: 'AbortError' });
    expect(h.host).toHaveBeenCalledTimes(4);
    // The handed-off slot came back: a new request is dispatched at once.
    const after = raw(h.fetch, '/after');
    await tick();
    expect(h.calls.some((call) => call.url === '/after')).toBe(true);
    h.calls.splice(0).forEach((call) => call.resolve(ok));
    await Promise.all([...held, after]);
  });
});
