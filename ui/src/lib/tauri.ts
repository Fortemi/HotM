/**
 * Tauri runtime detection and IPC utilities.
 *
 * Provides safe wrappers that work in both web and desktop contexts.
 * When running as a standalone web SPA, all Tauri calls gracefully no-op.
 *
 * Embedding-host integration: when HotM is loaded inside a shell that
 * publishes a `window.__HOTM_HOST__` adapter (see docs/host-adapter.md),
 * HTTP, SSE, and app config are routed through that adapter instead of
 * the Tauri HTTP plugin. This lets any Tauri/iframe host (not just the
 * standalone HotM Tauri app) embed HotM while keeping a single code
 * path in this repo.
 */

// --- Host adapter (generic embedding contract) ---

/**
 * Contract a shell can publish on `window.__HOTM_HOST__` to host HotM
 * inside its own window/iframe without relying on the Tauri HTTP plugin.
 *
 * All fields are optional except `network.sse.connect` and `network.fetch`
 * — both must be present for the adapter to be considered active.
 *
 * See `docs/host-adapter.md` for the full contract and lifecycle.
 */
export interface HotmHostAdapter {
  /**
   * Adapter contract version. Absent = pre-versioning era (treat as 0).
   * v1 hosts publish `version: 1`; same shape as v0, purely a discovery aid.
   */
  version?: number;
  network: {
    sse: {
      connect(args: {
        url: string;
        headers?: Record<string, string>;
      }): Promise<{ handle: string; event: string }>;
      close?(args: { handle: string }): Promise<void>;
    };
    fetch(args: {
      url: string;
      method?: string;
      headers?: Record<string, string>;
      body_b64?: string;
    }): Promise<{
      status: number;
      status_text?: string;
      headers?: Record<string, string>;
      body_b64?: string;
    }>;
  };
  config?: {
    api_base_url?: string;
  };
}

/**
 * Return the host adapter if the embedding shell has published one on
 * `globalThis.__HOTM_HOST__`.
 */
export function getHostAdapter(): HotmHostAdapter | null {
  if (typeof globalThis === "undefined") return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const g = globalThis as any;
  const adapter = g.__HOTM_HOST__ as HotmHostAdapter | undefined;
  if (!adapter?.network?.sse?.connect || !adapter?.network?.fetch) return null;
  return adapter;
}

/** Convenience wrapper: adapter is present and usable. */
export function hasHostAdapter(): boolean {
  return getHostAdapter() !== null;
}

// --- Tauri detection ---

/** Detect whether the app is running inside a Tauri webview */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Invoke a Tauri IPC command. Returns `undefined` when not in Tauri.
 *
 * Uses dynamic import so the @tauri-apps/api module is never loaded
 * in web-only builds (tree-shaken away by Vite).
 */
export async function invokeTauri<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T | undefined> {
  if (!isTauri()) return undefined;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

// --- App Config (runtime API URL for desktop builds) ---

export interface ComponentConfig {
  ollama: boolean;
  whisper: boolean;
}

export interface AppConfig {
  api_base_url: string;
  database_url?: string;
  file_storage_path?: string;
  components?: ComponentConfig;
  ollama_base_url?: string;
  whisper_base_url?: string;
}

let _cachedConfig: AppConfig | null = null;

/**
 * Load app config from the host adapter or the Tauri config file.
 * Returns undefined when neither source is available.
 * Caches the result for synchronous access via getCachedConfig().
 */
export async function loadAppConfig(): Promise<AppConfig | undefined> {
  const adapter = getHostAdapter();
  if (adapter?.config?.api_base_url) {
    const config: AppConfig = { api_base_url: adapter.config.api_base_url };
    _cachedConfig = config;
    return config;
  }
  const config = await invokeTauri<AppConfig>("get_app_config");
  if (config) {
    _cachedConfig = config;
  }
  return config;
}

/** Return the cached config loaded at startup. Null if not loaded yet. */
export function getCachedConfig(): AppConfig | null {
  return _cachedConfig;
}

/** Save config to disk and update the cache. */
export async function saveAppConfig(config: AppConfig): Promise<void> {
  await invokeTauri("save_app_config", { config });
  _cachedConfig = config;
}

/** Reset cached config (for testing). */
export function _resetConfigCache(): void {
  _cachedConfig = null;
}

// --- HTTP fetch (bypasses webview network restrictions) ---

let _tauriFetch: typeof globalThis.fetch | null = null;

/**
 * Initialize the host-proxied fetch.
 *
 * Resolution order:
 *   1. `window.__HOTM_HOST__.network.fetch` — embedding-host adapter.
 *      Preferred when present because some hosts (Linux WebKit2GTK)
 *      cannot read from synthetic `ReadableStream` responses produced
 *      by the Tauri HTTP plugin's SSE path.
 *   2. `@tauri-apps/plugin-http` — standalone Tauri desktop mode.
 *   3. Native `window.fetch` — web SPA mode (returned on demand by
 *      getTauriFetch()).
 *
 * Must be called at startup before API requests are made.
 */
export async function initTauriFetch(): Promise<void> {
  const adapter = getHostAdapter();
  if (adapter) {
    _tauriFetch = makeAdapterFetch(adapter);
    return;
  }
  if (!isTauri()) return;
  try {
    const mod = await import("@tauri-apps/plugin-http");
    _tauriFetch = mod.fetch;
  } catch {
    // Plugin not available — fall back to native fetch
  }
}

/**
 * Get the appropriate fetch function.
 * Returns the host-adapter / Tauri plugin fetch when available,
 * or the native window.fetch for web SPA mode.
 */
export function getTauriFetch(): typeof globalThis.fetch {
  return _tauriFetch || globalThis.fetch;
}


/** Maximum physical host fetches outstanding for callers that supply an AbortSignal. */
export const HOST_CANCELLABLE_CONCURRENCY = 4;

const budgetedSignals = new WeakSet<AbortSignal>();

/**
 * Opt a request signal into the shared host budget below. The API client marks
 * the signals of requests whose caller supplied an AbortSignal; its internal
 * per-request context signal is not marked, so ordinary calls are unaffected.
 */
export function markHostBudgeted(signal: AbortSignal): AbortSignal {
  budgetedSignals.add(signal);
  return signal;
}

function hostAbortError(): Error {
  const error = new Error("The request was aborted.");
  error.name = "AbortError";
  return error;
}

/**
 * Cancellation for host-adapter fetches.
 *
 * `HotmHostAdapter.network.fetch` accepts no AbortSignal (and an AbortSignal is
 * not structured-cloneable, so it is deliberately not forwarded to a
 * postMessage host). Limitation: the host operation itself cannot be cancelled.
 * Callers that pass `init.signal` therefore get a prompt AbortError, but the
 * physical host call keeps running until the host settles it. To keep the
 * outstanding host work bounded, every request whose signal is marked with
 * markHostBudgeted holds one slot
 * of a shared budget (HOST_CANCELLABLE_CONCURRENCY) that is released only when
 * the host call physically settles, never on logical cancellation. Consequence:
 * host calls that never settle keep their slots, and if all four hang, later
 * signalled requests wait (and still reject promptly when aborted) until the
 * host settles one; slots are never freed on a timer while work is outstanding.
 * The budget
 * lives as long as the adapter (so across load pools and refreshes). Other
 * requests are not counted or delayed, but still reject promptly on abort.
 */
function createCancellableHostBudget(limit: number) {
  let held = 0;
  const waiters: Array<() => void> = [];
  const release = () => {
    const next = waiters.shift();
    if (next) next();
    else held--;
  };
  const acquire = (signal: AbortSignal): Promise<void> => {
    if (signal.aborted) return Promise.reject(hostAbortError());
    if (held < limit) {
      held++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        const i = waiters.indexOf(grant);
        if (i >= 0) waiters.splice(i, 1);
        reject(hostAbortError());
      };
      waiters.push(grant);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  };
  return { acquire, release };
}

/**
 * Build a `fetch` implementation that routes through the host adapter.
 * Handles both regular HTTP (`network.fetch`) and SSE (`network.sse.connect`)
 * by inspecting the Accept header for `text/event-stream`.
 *
 * For SSE, returns a Response backed by a ReadableStream that receives
 * events from the adapter via postMessage. Note: some webviews struggle
 * reading synthetic streams — the events API (see api/events.ts) prefers
 * the direct postMessage path (`connectHostProxy`) when an adapter is
 * present, which avoids this synthetic stream entirely.
 */
function makeAdapterFetch(adapter: HotmHostAdapter): typeof globalThis.fetch {
  const hostBudget = createCancellableHostBudget(HOST_CANCELLABLE_CONCURRENCY);
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = init?.method || "GET";
    const headers: Record<string, string> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((v, k) => {
          headers[k] = v;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) headers[k] = v;
      } else {
        Object.assign(headers, init.headers);
      }
    }

    const accept = headers["accept"] || headers["Accept"] || "";
    if (accept.includes("text/event-stream")) {
      const { handle } = await adapter.network.sse.connect({ url, headers });
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          function onMsg(ev: MessageEvent) {
            const d = ev.data as
              | {
                  __hotm_host_event?: boolean;
                  event?: string;
                  handle?: string;
                  payload?: { type?: string; id?: string; data?: string };
                }
              | undefined;
            if (!d) return;
            const isEvent = d.__hotm_host_event;
            if (!isEvent || d.event !== "network.sse" || d.handle !== handle)
              return;
            const p = d.payload;
            if (!p) return;
            if (p.type === "__close" || p.type === "__error") {
              window.removeEventListener("message", onMsg);
              try {
                controller.close();
              } catch {
                /* already closed */
              }
              return;
            }
            let lines = "";
            if (p.type && p.type !== "message") lines += `event: ${p.type}\n`;
            if (p.id) lines += `id: ${p.id}\n`;
            if (p.data) {
              for (const dl of p.data.split("\n")) lines += `data: ${dl}\n`;
            }
            lines += "\n";
            try {
              controller.enqueue(encoder.encode(lines));
            } catch {
              /* closed */
            }
          }
          window.addEventListener("message", onMsg);
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }

    let bodyB64 = "";
    if (init?.body) {
      const body = init.body;
      let bytes: Uint8Array;
      if (typeof body === "string") {
        bytes = new TextEncoder().encode(body);
      } else if (body instanceof Blob) {
        bytes = new Uint8Array(await body.arrayBuffer());
      } else if (body instanceof ArrayBuffer) {
        bytes = new Uint8Array(body);
      } else if (ArrayBuffer.isView(body)) {
        bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      } else if (body instanceof URLSearchParams) {
        bytes = new TextEncoder().encode(body.toString());
      } else {
        throw new Error("Host adapter fetch does not support this request body type");
      }

      let binary = "";
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode(...chunk);
      }
      bodyB64 = btoa(binary);
    }

    const signal = init?.signal ?? undefined;
    if (signal?.aborted) throw hostAbortError();
    const budgeted = !!signal && budgetedSignals.has(signal);
    if (signal && budgeted) {
      await hostBudget.acquire(signal);
      // Acquisition resumes asynchronously, so the caller may have aborted in
      // between (including on a queued handoff). Return the slot unused rather
      // than dispatching physical host work nobody is waiting for.
      if (signal.aborted) {
        hostBudget.release();
        throw hostAbortError();
      }
    }
    let hostCall: ReturnType<typeof adapter.network.fetch>;
    try {
      hostCall = adapter.network.fetch({
        url,
        method,
        headers,
        ...(bodyB64 ? { body_b64: bodyB64 } : {}),
      });
    } catch (error) {
      if (budgeted) hostBudget.release();
      throw error;
    }
    if (budgeted) {
      // Release on physical settlement only; a late rejection is handled here.
      const release = () => hostBudget.release();
      hostCall.then(release, release);
    }
    const r = signal
      ? await new Promise<Awaited<typeof hostCall>>((resolve, reject) => {
          const onAbort = () => reject(hostAbortError());
          if (signal.aborted) return onAbort();
          signal.addEventListener("abort", onAbort, { once: true });
          hostCall.then(
            (v) => { signal.removeEventListener("abort", onAbort); resolve(v); },
            (e) => { signal.removeEventListener("abort", onAbort); reject(e); },
          );
        })
      : await hostCall;

    const bodyBytes = r.body_b64
      ? Uint8Array.from(atob(r.body_b64), (c) => c.charCodeAt(0))
      : new Uint8Array(0);

    return new Response(bodyBytes, {
      status: r.status,
      statusText: r.status_text || "",
      headers: r.headers || {},
    });
  };
}

/**
 * Listen for a Tauri event emitted from the Rust backend.
 * Returns an unsubscribe function; call it on component unmount.
 * No-ops when not running in Tauri (returns a no-op unsubscribe).
 */
export async function listenTauriEvent<T = unknown>(
  event: string,
  handler: (event: { payload: T }) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  try {
    const { listen } = await import("@tauri-apps/api/event");
    return listen<T>(event, handler);
  } catch {
    return () => {};
  }
}

/** Render PlantUML to SVG via Tauri command. Returns undefined in web mode. */
export async function renderPlantUML(
  code: string,
): Promise<string | undefined> {
  return invokeTauri<string>("render_plantuml", { code });
}

/** Check PlantUML server availability via Tauri. Returns undefined in web mode. */
export async function ensurePlantUML(): Promise<void> {
  await invokeTauri<void>("ensure_plantuml");
}

// --- Tauri blob URL helper for cross-origin resources ---

import { useState, useEffect } from "react";

/**
 * React hook that resolves a remote URL to a displayable src.
 *
 * In browser mode the URL is returned as-is (same-origin or CORS works).
 * In Tauri mode the webview can't load cross-origin resources directly,
 * so we fetch through the HTTP plugin and return a blob: URL.
 *
 * Revokes the blob URL on unmount or URL change to prevent leaks.
 */
export function useBlobUrl(
  url: string | undefined,
  options?: { forceFetch?: boolean; headers?: HeadersInit },
): string | undefined {
  const [blobUrl, setBlobUrl] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!url) {
      setBlobUrl(undefined);
      return;
    }

    // In browser mode, direct URLs work fine
    if (!options?.forceFetch && !isTauri() && !hasHostAdapter()) {
      setBlobUrl(url);
      return;
    }

    let revoked = false;
    let currentBlobUrl: string | null = null;

    getTauriFetch()(url, options?.headers ? { headers: options.headers } : undefined)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        if (revoked) return;
        currentBlobUrl = URL.createObjectURL(blob);
        setBlobUrl(currentBlobUrl);
      })
      .catch((err) => {
        console.error("useBlobUrl failed:", err);
        if (!revoked) setBlobUrl(undefined);
      });

    return () => {
      revoked = true;
      if (currentBlobUrl) {
        URL.revokeObjectURL(currentBlobUrl);
      }
    };
  }, [url, options?.forceFetch, options?.headers]);

  return blobUrl;
}
