/**
 * A stored model selection must survive normalization against an incomplete
 * catalog (Core v2026.11.2 shape: Ollama-only, no kind/context_window_source,
 * zero-window models hidden by the UI filter) and reach the chat request.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const mockGetModels = vi.fn();
const mockNativeStream = vi.fn();
vi.mock('@/api', () => ({
  api: {
    chat: {
      getModels: (...args: unknown[]) => mockGetModels(...args),
      stream: (...args: unknown[]) => mockNativeStream(...args),
      send: vi.fn(),
    },
  },
}));
vi.mock('@ai-sdk/react', () => ({
  useChat: vi.fn(() => ({
    messages: [],
    sendMessage: vi.fn(),
    status: 'ready',
    error: undefined,
    setMessages: vi.fn(),
    stop: vi.fn(),
    clearError: vi.fn(),
    addToolOutput: vi.fn(),
    addToolApprovalResponse: vi.fn(),
  })),
}));
vi.mock('ai', () => ({
  DefaultChatTransport: vi.fn(function (this: Record<string, unknown>) {
    this._type = 'DefaultChatTransport';
  }),
  lastAssistantMessageIsCompleteWithApprovalResponses: vi.fn(),
}));

import { useChatModels } from '../useChatModels';
import { useAgentConfig } from '../useAgentConfig';
import { useAgentChat } from '../useAgentChat';
import { useNormalizedModelSelection } from '../useNormalizedModelSelection';

// Core v2026.11.2 shaped entries: no kind, no context_window_source.
const legacy = (model: string, context_window: number) => ({
  model,
  context_window,
  max_output_tokens: 1024,
  supports_thinking: false,
  thinking_type: 'none',
  speed_tok_s: 0,
  parameter_size: '',
  family: '',
});

function useWiring() {
  const { config, setConfig } = useAgentConfig();
  const { models } = useChatModels(config.provider);
  useNormalizedModelSelection(config, setConfig, models);
  const chat = useAgentChat({ config });
  return { config, models, chat };
}

describe('stored model routing against an incomplete catalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockNativeStream.mockResolvedValue({ content: 'ok', events: [] });
  });

  it.each([
    ['a non-Ollama slug the Ollama-only list omits', 'openai:gpt-4o'],
    ['a custom Ollama model hidden by the zero-window filter', 'my-custom:latest'],
  ])('keeps %s through persistence and into the request', async (_label, stored) => {
    localStorage.setItem('hotm:agent-provider', JSON.stringify({ provider: 'fortemi', model: stored }));
    mockGetModels.mockResolvedValue({
      models: [legacy('llama3.2', 131072), legacy('my-custom:latest', 0), legacy('nomic-embed-text', 0)],
      default_model: 'llama3.2',
    });

    const { result } = renderHook(() => useWiring());
    await waitFor(() => expect(result.current.models).toHaveLength(1));
    expect(result.current.models.map((m) => m.model)).toEqual(['llama3.2']);

    expect(result.current.config.model).toBe(stored);
    expect(JSON.stringify(localStorage)).toContain(stored);

    await act(async () => {
      await result.current.chat.sendMessage('hi');
    });
    expect(mockNativeStream).toHaveBeenCalledWith(
      expect.objectContaining({ model: stored }),
      expect.anything(),
    );
  });
});
