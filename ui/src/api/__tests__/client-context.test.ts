import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../client';
import { setApiBearerToken, setActiveTenantId } from '../auth-context';
import { setActiveMemory } from '../memory-context';

vi.mock('@/lib/tauri', () => ({ getTauriFetch: () => globalThis.fetch, markHostBudgeted: (s: AbortSignal) => s }));
const fetchMock = vi.fn();
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
beforeEach(() => {
  localStorage.clear(); setActiveTenantId(null); setApiBearerToken('session-a');
  vi.stubGlobal('fetch', fetchMock); fetchMock.mockReset();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); });

describe('HTTP context fencing', () => {
  it.each(['get','getText'] as const)('rejects %s response after context changes', async method => {
    const response = deferred<Response>(); fetchMock.mockReturnValueOnce(response.promise);
    const request = createApiClient('/api/v1')[method]('/notes');
    const rejected = expect(request).rejects.toMatchObject({ name: 'ContextChangedError' });
    setApiBearerToken('session-b');
    response.resolve(new Response('{"title":"old note"}'));
    await rejected; expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('rejects late JSON decoding after archive replacement', async () => {
    const decoded = deferred<object>();
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: () => decoded.promise });
    const request = createApiClient('/api/v1').get('/notes');
    const rejected = expect(request).rejects.toMatchObject({ name: 'ContextChangedError' });
    await Promise.resolve(); setActiveMemory('another-archive');
    decoded.resolve({ title: 'old note' }); await rejected;
  });
  it('does not submit a mutation after its admission waited across sessions', async () => {
    const gate = deferred<void>(), client = createApiClient('/api/v1');
    client.setMutationGate(() => gate.promise);
    fetchMock.mockResolvedValue(new Response('{}'));
    const request = client.post('/notes', { title: 'old intent' });
    const rejected = expect(request).rejects.toMatchObject({ name: 'ContextChangedError' });
    setApiBearerToken('session-b'); gate.resolve(); await rejected;
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each(['server','network'])('stops %s retries after context replacement', async failure => {
    vi.useFakeTimers();
    if (failure === 'server') fetchMock.mockResolvedValue(new Response('{}', { status: 503 }));
    else fetchMock.mockRejectedValue(new Error('offline'));
    const request = createApiClient('/api/v1').get('/notes');
    const rejected = expect(request).rejects.toMatchObject({ name: 'ContextChangedError' });
    await vi.advanceTimersByTimeAsync(0);
    setApiBearerToken('session-b');
    await vi.runAllTimersAsync(); await rejected;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('rejects a pending response even after token A-B-A', async () => {
    const response = deferred<Response>(); fetchMock.mockReturnValueOnce(response.promise);
    const request = createApiClient('/api/v1').get('/notes');
    const rejected = expect(request).rejects.toMatchObject({ name: 'ContextChangedError' });
    setApiBearerToken('session-b'); setApiBearerToken('session-a');
    response.resolve(new Response('{}')); await rejected;
  });

  it('aborts the fetch when the caller signal aborts and stops retrying', async () => {
    let fetchSignal: AbortSignal | undefined;
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_, reject) => {
      fetchSignal = init.signal as AbortSignal;
      fetchSignal.addEventListener('abort', () => reject(new Error('fetch aborted')));
    }));
    const caller = new AbortController();
    const request = createApiClient('/api/v1').get('/notes/1', undefined, undefined, caller.signal);
    const rejected = expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await Promise.resolve();
    expect(fetchSignal?.aborted).toBe(false);
    caller.abort();
    await rejected;
    expect(fetchSignal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('still aborts the fetch on context change when a caller signal is supplied', async () => {
    let fetchSignal: AbortSignal | undefined;
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_, reject) => {
      fetchSignal = init.signal as AbortSignal;
      fetchSignal.addEventListener('abort', () => reject(new Error('fetch aborted')));
    }));
    const request = createApiClient('/api/v1').get('/notes/1', undefined, undefined, new AbortController().signal);
    const rejected = expect(request).rejects.toMatchObject({ name: 'ContextChangedError' });
    await Promise.resolve();
    setApiBearerToken('session-b');
    await rejected;
    expect(fetchSignal?.aborted).toBe(true);
  });
  it('rejects without calling fetch when the caller signal is already aborted', async () => {
    const caller = new AbortController(); caller.abort();
    await expect(createApiClient('/api/v1').get('/notes/1', undefined, undefined, caller.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
