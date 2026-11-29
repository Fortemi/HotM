import { describe, it, expect } from 'vitest';
import type { ChatModelInfo } from '@/api';
import { slugModelPart, normalizeModelSelection, isDefaultSelection } from '../model-slugs';

const model = (slug: string): ChatModelInfo => ({
  model: slug,
  kind: 'chat',
  context_window_source: 'registry',
  context_window: 8192,
  max_output_tokens: 1024,
  supports_thinking: false,
  thinking_type: 'none',
  speed_tok_s: 0,
  parameter_size: '',
  family: '',
});

describe('slugModelPart', () => {
  it('strips known provider prefixes', () => {
    expect(slugModelPart('ollama:qwen3:8b')).toBe('qwen3:8b');
    expect(slugModelPart('llamacpp:default')).toBe('default');
    expect(slugModelPart('openrouter:anthropic/claude-sonnet-4')).toBe('anthropic/claude-sonnet-4');
  });

  it('leaves bare slugs, including tag-style ids, unchanged', () => {
    expect(slugModelPart('qwen3:8b')).toBe('qwen3:8b');
    expect(slugModelPart('llama3.2')).toBe('llama3.2');
  });
});

describe('normalizeModelSelection', () => {
  const models = [model('qwen3:8b'), model('ollama:llama3.2'), model('llamacpp:granite')];

  it('keeps undefined (server default)', () => {
    expect(normalizeModelSelection(undefined, models)).toBeUndefined();
  });

  it('keeps an exact canonical slug', () => {
    expect(normalizeModelSelection('qwen3:8b', models)).toBe('qwen3:8b');
    expect(normalizeModelSelection('llamacpp:granite', models)).toBe('llamacpp:granite');
  });

  it('migrates a bare id that uniquely matches a qualified slug', () => {
    expect(normalizeModelSelection('llama3.2', models)).toBe('ollama:llama3.2');
    expect(normalizeModelSelection('granite', models)).toBe('llamacpp:granite');
  });

  it('keeps the stored id when the bare id is ambiguous', () => {
    const ambiguous = [model('ollama:x'), model('llamacpp:x')];
    expect(normalizeModelSelection('x', ambiguous)).toBe('x');
  });

  it('keeps a stored id that the (possibly incomplete) list omits', () => {
    expect(normalizeModelSelection('gone-model', models)).toBe('gone-model');
    expect(normalizeModelSelection('openai:gpt-4o', models)).toBe('openai:gpt-4o');
  });

  it('prefers an exact match over a qualified model-part match', () => {
    const both = [model('x'), model('ollama:x')];
    expect(normalizeModelSelection('x', both)).toBe('x');
  });

  it('leaves the selection untouched while no models are loaded', () => {
    expect(normalizeModelSelection('llama3.2', [])).toBe('llama3.2');
  });
});

describe('isDefaultSelection', () => {
  it('treats unset and the canonical default slug as default', () => {
    expect(isDefaultSelection(undefined, 'qwen3:8b')).toBe(true);
    expect(isDefaultSelection('qwen3:8b', 'qwen3:8b')).toBe(true);
  });

  it('compares canonical slugs, not model parts', () => {
    expect(isDefaultSelection('ollama:qwen3:8b', 'qwen3:8b')).toBe(false);
    expect(isDefaultSelection('qwen3:8b', undefined)).toBe(false);
  });
});
