/**
 * useNormalizedModelSelection — migrates a persisted model id to the canonical
 * slug the server now returns (bare id -> provider-qualified slug) when the
 * alias is proven unique. Any other stored value is left as is.
 */

import { useEffect } from 'react';
import type { ChatModelInfo } from '@/api';
import type { ProviderConfig } from './providers';
import { normalizeModelSelection } from './model-slugs';

export function useNormalizedModelSelection(
  config: ProviderConfig,
  setConfig: (updates: Partial<ProviderConfig>) => void,
  models: ChatModelInfo[],
): void {
  const stored = config.model;
  useEffect(() => {
    if (config.provider !== 'fortemi' || !stored) return;
    const normalized = normalizeModelSelection(stored, models);
    if (normalized !== undefined && normalized !== stored) setConfig({ model: normalized });
  }, [config.provider, stored, models, setConfig]);
}
