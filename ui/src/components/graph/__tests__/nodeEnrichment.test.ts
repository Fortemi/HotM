import { describe, it, expect, vi } from 'vitest';
import {
  EnrichmentAbortedError,
  createFailureLogger,
  optionalCall,
  runBounded,
} from '../nodeEnrichment';

const apiError = (statusCode: number) => Object.assign(new Error('x'), { statusCode });

describe('optionalCall', () => {
  it.each([403, 404, 500])('returns fallback and reports for %i', async (status) => {
    const onFailure = vi.fn();
    const out = await optionalCall('concepts', () => Promise.reject(apiError(status)), [] as string[], onFailure);
    expect(out).toEqual([]);
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('returns fallback for network-style errors without a status', async () => {
    const onFailure = vi.fn();
    expect(await optionalCall('c', () => Promise.reject(new Error('boom')), null, onFailure)).toBeNull();
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('rethrows 401 without treating it as unavailable', async () => {
    const onFailure = vi.fn();
    await expect(optionalCall('c', () => Promise.reject(apiError(401)), [], onFailure)).rejects.toMatchObject({ statusCode: 401 });
    expect(onFailure).not.toHaveBeenCalled();
  });
});

describe('createFailureLogger', () => {
  it('logs once per resource+status kind', () => {
    const log = vi.fn();
    const report = createFailureLogger(log);
    for (let i = 0; i < 10; i++) report('note concepts', apiError(403));
    report('note concepts', apiError(404));
    report('note detail', apiError(403));
    expect(log).toHaveBeenCalledTimes(3);
  });
});

describe('runBounded', () => {
  it('never exceeds the concurrency cap and preserves order', async () => {
    let inFlight = 0;
    let peak = 0;
    const items = Array.from({ length: 25 }, (_, i) => i);
    const out = await runBounded(items, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      return n * 2;
    }, { concurrency: 4 });
    expect(peak).toBe(4);
    expect(out).toEqual(items.map((n) => n * 2));
  });

  it('stops starting new work after abort', async () => {
    const controller = new AbortController();
    const started: number[] = [];
    const p = runBounded(Array.from({ length: 20 }, (_, i) => i), async (n) => {
      started.push(n);
      if (n === 1) controller.abort();
      await new Promise((r) => setTimeout(r, 2));
    }, { concurrency: 2, signal: controller.signal });
    await expect(p).rejects.toBeInstanceOf(EnrichmentAbortedError);
    expect(started.length).toBeLessThan(20);
  });

  it('rethrows the first task error and stops dispatching', async () => {
    const started: number[] = [];
    await expect(runBounded(Array.from({ length: 20 }, (_, i) => i), async (n) => {
      started.push(n);
      if (n === 2) throw apiError(401);
      await new Promise((r) => setTimeout(r, 2));
    }, { concurrency: 3 })).rejects.toMatchObject({ statusCode: 401 });
    expect(started.length).toBeLessThan(20);
  });

  it('rejects promptly on a 401 and aborts a hung sibling', async () => {
    let siblingSignal: AbortSignal | undefined;
    const result = runBounded([0, 1], (n, _i, signal) => {
      if (n === 0) {
        siblingSignal = signal;
        return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('abort'))));
      }
      return Promise.reject(apiError(401));
    }, { concurrency: 2 });
    await expect(result).rejects.toMatchObject({ statusCode: 401 });
    expect(siblingSignal?.aborted).toBe(true);
  });

  it('rejects promptly on outer abort even when a task never settles', async () => {
    const controller = new AbortController();
    const result = runBounded([0], () => new Promise<never>(() => {}), { signal: controller.signal });
    controller.abort();
    await expect(result).rejects.toBeInstanceOf(EnrichmentAbortedError);
  });
});

describe('optionalCall cancellation', () => {
  it('treats a failure after abort as cancellation, not a fallback', async () => {
    const controller = new AbortController();
    const onFailure = vi.fn();
    controller.abort();
    await expect(optionalCall('c', () => Promise.reject(new Error('aborted')), null, onFailure, controller.signal))
      .rejects.toBeInstanceOf(EnrichmentAbortedError);
    expect(onFailure).not.toHaveBeenCalled();
  });
});
