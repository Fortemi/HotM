/**
 * Chat model slug helpers.
 *
 * GET /chat/models returns canonical slugs: bare for the server's default
 * provider, provider-qualified (`openai:gpt-4o`, `llamacpp:name`) otherwise.
 * Older HotM builds persisted bare model ids, so a stored selection may need
 * to be matched against the returned list.
 */

import type { ChatModelInfo } from '@/api';

/** Provider ids the server qualifies slugs with (matches Core provider profiles). */
const KNOWN_PROVIDER_IDS = ['ollama', 'llamacpp', 'openai', 'openrouter'] as const;

/**
 * The model part of a slug: strips a leading known `provider:` prefix.
 * `ollama:qwen3:8b` -> `qwen3:8b`; `qwen3:8b` is returned unchanged because
 * `qwen3` is a model family, not a provider.
 */
export function slugModelPart(slug: string): string {
  for (const id of KNOWN_PROVIDER_IDS) {
    const prefix = `${id}:`;
    if (slug.startsWith(prefix) && slug.length > prefix.length) {
      return slug.slice(prefix.length);
    }
  }
  return slug;
}

/**
 * Normalize a persisted model selection against the models the server returned.
 *
 * - undefined stays undefined (server default).
 * - An exact canonical slug match is kept.
 * - A bare id that matches exactly one qualified slug's model part migrates to
 *   that slug.
 * - Anything else (absent from the list, or ambiguous across providers) is kept
 *   untouched. The catalog can be incomplete (older Core lists only discovered
 *   Ollama models, and the UI hides zero-window models), so omission is not
 *   proof that a stored selection is invalid and never triggers a fallback.
 *
 * With no models loaded the stored value is returned untouched, so a failed or
 * pending fetch never discards the user's selection.
 */
export function normalizeModelSelection(
  stored: string | undefined,
  models: ChatModelInfo[],
): string | undefined {
  if (!stored || models.length === 0) return stored;
  if (models.some((m) => m.model === stored)) return stored;
  const matches = models.filter((m) => slugModelPart(m.model) === stored);
  return matches.length === 1 ? matches[0].model : stored;
}

/**
 * The stored selection when it is a real choice that the discovered list does
 * not contain (so a Select has no matching item and would render blank).
 * Undefined for unset, default, or listed selections.
 */
export function unlistedSelection(
  selected: string | undefined,
  defaultModel: string | undefined,
  models: ChatModelInfo[],
): string | undefined {
  if (!selected || isDefaultSelection(selected, defaultModel)) return undefined;
  return models.some((m) => m.model === selected) ? undefined : selected;
}

/** True when the selection is unset or is the server's canonical default slug. */
export function isDefaultSelection(
  selected: string | undefined,
  defaultModel: string | undefined,
): boolean {
  return !selected || (defaultModel !== undefined && selected === defaultModel);
}
