/**
 * Real Radix Select (not mocked): a stored model the server list omits must
 * show an explicit label in the trigger, never a blank one, and the default
 * sentinel behaviour must stay intact.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const cfg = vi.hoisted(() => ({ model: undefined as string | undefined }));
const modelState = vi.hoisted(() => ({
  models: [] as Array<Record<string, unknown>>,
}));

vi.mock('../useAgentConfig', () => ({
  useAgentConfig: () => ({
    config: { provider: 'fortemi', model: cfg.model, maxSteps: 5, temperature: 0.7 },
    setConfig: vi.fn(),
    resetConfig: vi.fn(),
  }),
}));
vi.mock('../useChatModels', () => ({
  useChatModels: () => ({
    models: modelState.models,
    defaultModel: 'llama3.2',
    isLoading: false,
    error: undefined,
    refresh: vi.fn(),
  }),
}));
vi.mock('../useAgentChat', () => ({
  useAgentChat: () => ({
    messages: [],
    isLoading: false,
    error: undefined,
    sendMessage: vi.fn(),
    clearMessages: vi.fn(),
    clearError: vi.fn(),
    stop: vi.fn(),
    setMessages: vi.fn(),
    pendingConfirmation: null,
    resolveConfirmation: vi.fn(),
  }),
}));
vi.mock('../useAgentPrivileges', () => ({
  useAgentPrivileges: () => ({
    mode: 'assisted',
    setMode: vi.fn(),
    settings: { mode: 'assisted', overrides: {}, sessionAllowlist: [] },
    sessionId: 'agent_test_session_000001',
    policyError: null,
    clearPolicyError: vi.fn(),
  }),
}));
vi.mock('../ChatMessage', () => ({ ChatMessage: () => <div /> }));
vi.mock('../ChatInput', () => ({ ChatInput: () => <div /> }));
vi.mock('../ConfirmationCard', () => ({ ConfirmationCard: () => <div /> }));
vi.mock('@/api', () => ({ api: { chat: { getModels: vi.fn(), sendMessage: vi.fn() } } }));

import { AgentPanel } from '../AgentPanel';
import { AgentSettings } from '../AgentSettings';

const entry = (model: string) => ({
  model,
  context_window: 8192,
  max_output_tokens: 1024,
  supports_thinking: false,
  thinking_type: 'none',
  speed_tok_s: 0,
  parameter_size: '3B',
  family: '',
});

const surfaces: Array<[string, () => React.ReactElement, string]> = [
  ['AgentPanel', () => <AgentPanel />, 'llama3.2 (default)'],
  ['AgentSettings', () => <AgentSettings onClose={vi.fn()} />, 'Use server default (llama3.2)'],
];

describe.each(surfaces)('real Select in %s', (_name, ui, defaultLabel) => {
  beforeEach(() => {
    modelState.models = [entry('llama3.2'), entry('qwen3:8b')];
    cfg.model = undefined;
  });

  const trigger = () =>
    screen.getAllByRole('combobox').find((c) => /llama3\.2|gpt-4o|qwen3/.test(c.textContent ?? ''))!;

  it('labels an unlisted stored slug instead of rendering a blank trigger', async () => {
    cfg.model = 'openai:gpt-4o';
    render(ui());
    await waitFor(() =>
      expect(screen.getAllByRole('combobox').some((c) =>
        c.textContent === 'openai:gpt-4o (not in server list)')).toBe(true),
    );
  });

  it('shows the default sentinel for unset and exact-default selections', async () => {
    for (const stored of [undefined, 'llama3.2']) {
      cfg.model = stored;
      const { unmount } = render(ui());
      await waitFor(() => expect(trigger().textContent).toContain(defaultLabel));
      unmount();
    }
  });

  it('shows a listed stored slug as itself, without the absent marker', async () => {
    cfg.model = 'qwen3:8b';
    render(ui());
    await waitFor(() => expect(trigger().textContent).toContain('qwen3:8b'));
    expect(trigger().textContent).not.toContain('not in server list');
  });
});
