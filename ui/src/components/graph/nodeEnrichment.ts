/**
 * Optional per-node enrichment for the graph view.
 *
 * Per-node detail/concept lookups only decorate nodes; a failure must never
 * break the graph. Non-auth failures (403, 404, 5xx, network) mean "unavailable
 * for this node". 401 is rethrown so session expiry still surfaces through the
 * normal auth/error path. Concurrency is bounded and work stops on abort.
 */

export const ENRICHMENT_CONCURRENCY = 4;

export class EnrichmentAbortedError extends Error {
  constructor() {
    super('Graph enrichment aborted');
    this.name = 'EnrichmentAbortedError';
  }
}

export function getErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const e = error as { statusCode?: unknown; status?: unknown };
  const status = e.statusCode ?? e.status;
  return typeof status === 'number' ? status : null;
}

export function isUnauthorizedError(error: unknown): boolean {
  return getErrorStatus(error) === 401;
}

/** Logs each failure kind (resource + status) at most once per tracker. */
export function createFailureLogger(log: (message: string) => void = console.warn) {
  const seen = new Set<string>();
  return (resource: string, error: unknown): void => {
    const status = getErrorStatus(error);
    const kind = `${resource}:${status ?? 'error'}`;
    if (seen.has(kind)) return;
    seen.add(kind);
    log(
      `Graph enrichment: ${resource} unavailable (${status ?? 'request failed'}); `
      + 'rendering nodes without it. Further failures of this kind are not logged.',
    );
  };
}

/**
 * Optional call: resolves to `fallback` on any non-401 failure (reporting it),
 * rethrows 401 so the auth flow handles it. When `signal` is aborted, a failure
 * is a cancellation, not an unavailable resource: it is neither reported nor
 * replaced by the fallback.
 */
export async function optionalCall<T>(
  resource: string,
  call: () => Promise<T>,
  fallback: T,
  onFailure: (resource: string, error: unknown) => void,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (signal?.aborted) throw new EnrichmentAbortedError();
    if (isUnauthorizedError(error)) throw error;
    onFailure(resource, error);
    return fallback;
  }
}

/**
 * Run `task` over `items` with at most `concurrency` in flight. The first
 * failure (for example a 401) or an abort of `signal` rejects immediately,
 * without waiting for in-flight siblings. The `signal` given to each task
 * aborts on that failure or abort, so siblings can cancel their requests; their
 * later settlements are ignored. No new work starts once the pool has settled.
 */
export function runBounded<I, O>(
  items: readonly I[],
  task: (item: I, index: number, signal: AbortSignal) => Promise<O>,
  options: { concurrency?: number; signal?: AbortSignal } = {},
): Promise<O[]> {
  const { concurrency = ENRICHMENT_CONCURRENCY, signal } = options;
  const results = new Array<O>(items.length);

  return new Promise<O[]>((resolve, reject) => {
    const pool = new AbortController();
    let settled = false;
    let next = 0;
    let active = 0;

    const detach = () => signal?.removeEventListener('abort', onOuterAbort);
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      detach();
      pool.abort();
      reject(error);
    };
    function onOuterAbort() {
      fail(new EnrichmentAbortedError());
    }

    if (signal?.aborted) return fail(new EnrichmentAbortedError());
    signal?.addEventListener('abort', onOuterAbort, { once: true });
    if (items.length === 0) {
      settled = true;
      detach();
      return resolve(results);
    }

    const worker = async () => {
      active++;
      try {
        while (!settled) {
          const index = next++;
          if (index >= items.length) return;
          try {
            results[index] = await task(items[index], index, pool.signal);
          } catch (error) {
            fail(error);
            return;
          }
        }
      } finally {
        active--;
        if (!settled && active === 0 && next >= items.length) {
          settled = true;
          detach();
          resolve(results);
        }
      }
    };

    const count = Math.max(1, Math.min(concurrency, items.length));
    for (let i = 0; i < count; i++) void worker();
  });
}
