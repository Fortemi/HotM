/**
 * useChatModels — fetches available chat models from the Fortemi API.
 *
 * Only fetches when the provider is 'fortemi' (since Fortemi proxies Ollama
 * and exposes the models endpoint). For other providers, returns empty state.
 *
 * The result is shared: every mounted consumer (AgentPanel, AgentSettings)
 * reads one module-level store, so concurrent consumers trigger a single
 * request. The store is cleared when the last consumer unmounts, so a fresh
 * mount still refetches, and refresh() refetches for all consumers (a refresh during an in-flight
 * fetch queues a single follow-up fetch).
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { api } from '@/api';
import type { ChatModelInfo } from '@/api';
import type { AgentProvider } from './providers';

export interface UseChatModelsReturn {
  models: ChatModelInfo[];
  defaultModel: string | undefined;
  isLoading: boolean;
  error: string | undefined;
  refresh: () => void;
}

interface ModelsState {
  models: ChatModelInfo[];
  defaultModel: string | undefined;
  isLoading: boolean;
  error: string | undefined;
  /** True once a fetch has settled (success or failure). */
  settled: boolean;
}

const EMPTY_STATE: ModelsState = {
  models: [],
  defaultModel: undefined,
  isLoading: false,
  error: undefined,
  settled: false,
};

let state: ModelsState = EMPTY_STATE;
let inFlight = false;
/** An explicit refresh arrived during a fetch; run exactly one follow-up when it ends. */
let refreshQueued = false;
/** Bumped on reset so a fetch started before the last consumer left is ignored. */
let generation = 0;
const listeners = new Set<() => void>();

function setState(next: ModelsState) {
  state = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      generation += 1;
      inFlight = false;
      refreshQueued = false;
      state = EMPTY_STATE;
    }
  };
}

function getState(): ModelsState {
  return state;
}

/** Prefer the server's `kind`; older servers omit it, so fall back to context_window. */
function isChatModel(m: ChatModelInfo): boolean {
  return m.kind !== undefined ? m.kind === 'chat' : m.context_window > 0;
}

async function fetchModels(): Promise<void> {
  const gen = generation;
  inFlight = true;
  setState({ ...state, isLoading: true, error: undefined });
  try {
    const response = await api.chat.getModels();
    if (gen !== generation) return;
    setState({
      models: response.models.filter(isChatModel),
      defaultModel: response.default_model,
      isLoading: false,
      error: undefined,
      settled: true,
    });
  } catch (err) {
    if (gen !== generation) return;
    setState({
      models: [],
      defaultModel: undefined,
      isLoading: false,
      error: err instanceof Error ? err.message : 'Failed to fetch models',
      settled: true,
    });
  } finally {
    if (gen === generation) {
      inFlight = false;
      if (refreshQueued) {
        refreshQueued = false;
        void fetchModels();
      }
    }
  }
}

/** Fetch unless a request is already in flight or models are already loaded. */
function ensureLoaded(): void {
  if (inFlight) return;
  if (state.settled && !state.error) return;
  void fetchModels();
}

const noopSubscribe = () => () => {};

export function useChatModels(provider: AgentProvider): UseChatModelsReturn {
  const enabled = provider === 'fortemi';
  const shared = useSyncExternalStore(enabled ? subscribe : noopSubscribe, getState);

  useEffect(() => {
    if (enabled) ensureLoaded();
  }, [enabled]);

  const refresh = useCallback(() => {
    if (!enabled) return;
    if (inFlight) refreshQueued = true;
    else void fetchModels();
  }, [enabled]);

  if (!enabled) {
    return {
      models: [],
      defaultModel: undefined,
      isLoading: false,
      error: undefined,
      refresh,
    };
  }
  return {
    models: shared.models,
    defaultModel: shared.defaultModel,
    isLoading: shared.isLoading,
    error: shared.error,
    refresh,
  };
}
