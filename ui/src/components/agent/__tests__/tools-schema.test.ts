import { asSchema } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { agentTools } from '../tools';

vi.mock('@/api', () => ({ api: {} }));

describe('agent tool schema compatibility', () => {
  it('preserves search defaults and numeric coercion through AI SDK validation', async () => {
    const schema = asSchema(agentTools.search_notes.inputSchema);

    await expect(schema.validate!({ query: 'notes' })).resolves.toEqual({
      success: true,
      value: { query: 'notes', limit: 10, mode: 'hybrid' },
    });
    await expect(schema.validate!({ query: 'notes', limit: '5', tags: ['work'] })).resolves.toEqual({
      success: true,
      value: { query: 'notes', limit: 5, mode: 'hybrid', tags: ['work'] },
    });
  });

  it('preserves an explicit note title and the mutation default', async () => {
    await expect(asSchema(agentTools.create_note.inputSchema).validate!({
      content: 'New note',
      title: 'Meeting notes',
    })).resolves.toEqual({
      success: true,
      value: { content: 'New note', title: 'Meeting notes', revision_mode: 'standard' },
    });
  });

  it.each([
    {},
    { query: 123 },
    { query: 'notes', limit: 0 },
    { query: 'notes', limit: 51 },
    { query: 'notes', limit: 1.5 },
    { query: 'notes', limit: null },
    { query: 'notes', mode: 'unsupported' },
    { query: 'notes', mode: null },
    { query: 'notes', tags: [123] },
    { query: 'notes', tags: null },
    { query: 'notes', starred: 'true' },
  ])('retains required fields, limits and optional argument validation: %j', async (input) => {
    await expect(asSchema(agentTools.search_notes.inputSchema).validate!(input)).resolves.toMatchObject({
      success: false,
    });
  });

  it('converts every enabled tool to a provider object schema', async () => {
    for (const [name, definition] of Object.entries(agentTools)) {
      expect(await asSchema<unknown>(definition.inputSchema).jsonSchema, name).toMatchObject({
        type: 'object',
        properties: expect.any(Object),
        additionalProperties: false,
      });
    }
  });

  it('retains provider-visible search constraints and required fields', async () => {
    expect(await asSchema(agentTools.search_notes.inputSchema).jsonSchema).toMatchObject({
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'The search query' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
        mode: { type: 'string', enum: ['hybrid', 'fts', 'semantic'], default: 'hybrid' },
        tags: { type: 'array', items: { type: 'string' } },
      },
    });
  });
});
