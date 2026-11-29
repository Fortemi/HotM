import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import type { ChatModelInfo } from '@/api';

const mockGetModels = vi.fn();
vi.mock('@/api', () => ({
  api: { chat: { getModels: (...args: unknown[]) => mockGetModels(...args) } },
}));

import { useChatModels } from '../useChatModels';
import { useNormalizedModelSelection } from '../useNormalizedModelSelection';
import type { ProviderConfig } from '../providers';

const base = {
  max_output_tokens: 1024,
  supports_thinking: false,
  thinking_type: 'none',
  speed_tok_s: 0,
  parameter_size: '',
  family: '',
};

const chat = (model: string, extra: Partial<ChatModelInfo> = {}): ChatModelInfo => ({
  ...base,
  model,
  kind: 'chat',
  context_window_source: 'provider',
  context_window: 8192,
  ...extra,
});

describe('useChatModels', () => {
  beforeEach(() => {
    mockGetModels.mockReset();
  });

  describe('kind filter', () => {
    it('keeps chat entries and drops embedding entries by kind', async () => {
      mockGetModels.mockResolvedValue({
        models: [
          chat('qwen3:8b'),
          // kind wins even if a (hypothetical) embedding carries a window
          chat('nomic-embed', { kind: 'embedding', context_window: 2048 }),
        ],
        default_model: 'qwen3:8b',
      });
      const { result } = renderHook(() => useChatModels('fortemi'));
      await waitFor(() => expect(result.current.models).toHaveLength(1));
      expect(result.current.models[0].model).toBe('qwen3:8b');
      expect(result.current.defaultModel).toBe('qwen3:8b');
    });

    it('trusts kind=chat over context_window for a chat entry', async () => {
      mockGetModels.mockResolvedValue({
        models: [chat('odd', { context_window: 0 })],
        default_model: 'odd',
      });
      const { result } = renderHook(() => useChatModels('fortemi'));
      await waitFor(() => expect(result.current.models).toHaveLength(1));
    });

    it('falls back to context_window > 0 for older servers without kind', async () => {
      const old = (model: string, context_window: number): ChatModelInfo => {
        const m = chat(model, { context_window });
        delete m.kind;
        delete m.context_window_source;
        return m;
      };
      mockGetModels.mockResolvedValue({
        models: [old('llama3.2', 131072), old('nomic-embed-text', 0)],
        default_model: 'llama3.2',
      });
      const { result } = renderHook(() => useChatModels('fortemi'));
      await waitFor(() => expect(result.current.models).toHaveLength(1));
      expect(result.current.models[0].model).toBe('llama3.2');
    });

    it('accepts entries without size_bytes', async () => {
      mockGetModels.mockResolvedValue({
        models: [chat('llamacpp:granite')],
        default_model: 'llamacpp:granite',
      });
      const { result } = renderHook(() => useChatModels('fortemi'));
      await waitFor(() => expect(result.current.models[0]?.size_bytes).toBeUndefined());
      expect(result.current.models).toHaveLength(1);
    });
  });

  it('does not fetch for non-fortemi providers', () => {
    const { result } = renderHook(() => useChatModels('ollama'));
    expect(mockGetModels).not.toHaveBeenCalled();
    expect(result.current.models).toEqual([]);
  });

  it('surfaces fetch errors', async () => {
    mockGetModels.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useChatModels('fortemi'));
    await waitFor(() => expect(result.current.error).toBe('boom'));
    expect(result.current.models).toEqual([]);
  });

  describe('shared fetch', () => {
    it('issues a single request for concurrent consumers', async () => {
      mockGetModels.mockResolvedValue({ models: [chat('a')], default_model: 'a' });
      const panel = renderHook(() => useChatModels('fortemi'));
      const settings = renderHook(() => useChatModels('fortemi'));
      await waitFor(() => expect(panel.result.current.models).toHaveLength(1));
      await waitFor(() => expect(settings.result.current.models).toHaveLength(1));
      expect(mockGetModels).toHaveBeenCalledTimes(1);
    });

    it('lets a consumer mounting later reuse the loaded models', async () => {
      mockGetModels.mockResolvedValue({ models: [chat('a')], default_model: 'a' });
      const panel = renderHook(() => useChatModels('fortemi'));
      await waitFor(() => expect(panel.result.current.models).toHaveLength(1));
      const settings = renderHook(() => useChatModels('fortemi'));
      expect(settings.result.current.models).toHaveLength(1);
      expect(mockGetModels).toHaveBeenCalledTimes(1);
    });

    it('refresh refetches and updates every consumer', async () => {
      mockGetModels.mockResolvedValueOnce({ models: [chat('a')], default_model: 'a' });
      const panel = renderHook(() => useChatModels('fortemi'));
      const settings = renderHook(() => useChatModels('fortemi'));
      await waitFor(() => expect(panel.result.current.models).toHaveLength(1));

      mockGetModels.mockResolvedValueOnce({ models: [chat('a'), chat('b')], default_model: 'a' });
      act(() => settings.result.current.refresh());
      await waitFor(() => expect(panel.result.current.models).toHaveLength(2));
      expect(mockGetModels).toHaveBeenCalledTimes(2);
    });

    it('honours a refresh issued while a fetch is in flight with one follow-up fetch', async () => {
      let resolveFirst!: (v: unknown) => void;
      mockGetModels.mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }));
      mockGetModels.mockResolvedValueOnce({ models: [chat('a'), chat('b')], default_model: 'a' });
      const panel = renderHook(() => useChatModels('fortemi'));
      await waitFor(() => expect(mockGetModels).toHaveBeenCalledTimes(1));

      // Repeated refreshes during the fetch coalesce into a single follow-up.
      act(() => panel.result.current.refresh());
      act(() => panel.result.current.refresh());
      expect(mockGetModels).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveFirst({ models: [chat('a')], default_model: 'a' });
      });
      await waitFor(() => expect(panel.result.current.models).toHaveLength(2));
      expect(mockGetModels).toHaveBeenCalledTimes(2);
    });

    it('refetches on a fresh mount once all consumers have unmounted', async () => {
      mockGetModels.mockResolvedValue({ models: [chat('a')], default_model: 'a' });
      const first = renderHook(() => useChatModels('fortemi'));
      await waitFor(() => expect(first.result.current.models).toHaveLength(1));
      first.unmount();

      const second = renderHook(() => useChatModels('fortemi'));
      await waitFor(() => expect(second.result.current.models).toHaveLength(1));
      expect(mockGetModels).toHaveBeenCalledTimes(2);
    });
  });
});

describe('useNormalizedModelSelection', () => {
  const models = [chat('qwen3:8b'), chat('ollama:llama3.2')];
  const config = (model?: string, provider: ProviderConfig['provider'] = 'fortemi'): ProviderConfig => ({
    provider,
    model,
  });

  it('migrates a bare stored id to the qualified slug', () => {
    const setConfig = vi.fn();
    renderHook(() => useNormalizedModelSelection(config('llama3.2'), setConfig, models));
    expect(setConfig).toHaveBeenCalledWith({ model: 'ollama:llama3.2' });
  });

  it('never clears an unresolvable or ambiguous stored id', () => {
    const setConfig = vi.fn();
    renderHook(() => useNormalizedModelSelection(config('gone'), setConfig, models));
    const ambiguous = [chat('ollama:x'), chat('llamacpp:x')];
    renderHook(() => useNormalizedModelSelection(config('x'), setConfig, ambiguous));
    expect(setConfig).not.toHaveBeenCalled();
  });

  it('leaves a canonical selection alone', () => {
    const setConfig = vi.fn();
    renderHook(() => useNormalizedModelSelection(config('qwen3:8b'), setConfig, models));
    expect(setConfig).not.toHaveBeenCalled();
  });

  it('does nothing before models load or for other providers', () => {
    const setConfig = vi.fn();
    renderHook(() => useNormalizedModelSelection(config('llama3.2'), setConfig, []));
    renderHook(() => useNormalizedModelSelection(config('llama3.2', 'ollama'), setConfig, models));
    expect(setConfig).not.toHaveBeenCalled();
  });
});
