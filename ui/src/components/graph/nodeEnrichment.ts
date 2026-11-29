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
 * rethrows 401 so the auth flow handles it.
 */
export async function optionalCall<T>(
  resource: string,
  call: () => Promise<T>,
  fallback: T,
  onFailure: (resource: string, error: unknown) => void,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (isUnauthorizedError(error)) throw error;
    onFailure(resource, error);
    return fallback;
  }
}

/**
 * Run `task` over `items` with at most `concurrency` in flight. Stops starting
 * new work once `signal` aborts (throws EnrichmentAbortedError) or any task
 * throws (first error is rethrown after in-flight tasks settle).
 */
export async function runBounded<I, O>(
  items: readonly I[],
  task: (item: I, index: number) => Promise<O>,
  options: { concurrency?: number; signal?: AbortSignal } = {},
): Promise<O[]> {
  const { concurrency = ENRICHMENT_CONCURRENCY, signal } = options;
  const results = new Array<O>(items.length);
  let next = 0;
  let failure: { error: unknown } | null = null;

  const worker = async () => {
    while (!failure) {
      if (signal?.aborted) {
        failure = { error: new EnrichmentAbortedError() };
        return;
      }
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await task(items[index], index);
      } catch (error) {
        failure ??= { error };
        return;
      }
    }
  };

  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker);
  await Promise.all(workers);
  if (failure) throw (failure as { error: unknown }).error;
  if (signal?.aborted) throw new EnrichmentAbortedError();
  return results;
}
