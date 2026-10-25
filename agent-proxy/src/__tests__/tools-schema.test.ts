import { asSchema } from 'ai';
import { describe, expect, it } from 'vitest';
import {
  agentTools,
  createNoteTool,
  listNotesTool,
  searchNotesTool,
} from '../tools.js';

describe('tool input schemas', () => {
  it.each([
    { query: 'notes' },
    { query: 'notes', limit: null, mode: null },
    { query: 'notes', limit: undefined, mode: '' },
  ])('preserves search defaults for omitted or null LLM arguments: %j', async (input) => {
    const schema = asSchema(searchNotesTool.inputSchema);

    await expect(schema.validate!(input)).resolves.toEqual({
      success: true,
      value: expect.objectContaining({ query: 'notes', limit: 10, mode: 'hybrid' }),
    });
  });

  it('preserves numeric coercion and null optional filters', async () => {
    const schema = asSchema(searchNotesTool.inputSchema);

    await expect(schema.validate!({
      query: 'notes',
      limit: '5',
      tags: null,
      starred: null,
      collection: '',
    })).resolves.toEqual({
      success: true,
      value: {
        query: 'notes',
        limit: 5,
        mode: 'hybrid',
        tags: undefined,
        starred: undefined,
        collection: undefined,
      },
    });
  });

  it('preserves the list and mutation defaults', async () => {
    await expect(asSchema(listNotesTool.inputSchema).validate!({})).resolves.toEqual({
      success: true,
      value: { limit: 20, sort_by: 'created_at', sort_order: 'desc' },
    });
    await expect(asSchema(createNoteTool.inputSchema).validate!({
      content: 'New note',
      revision_mode: null,
    })).resolves.toEqual({
      success: true,
      value: { content: 'New note', revision_mode: 'standard' },
    });
  });

  it.each([
    {},
    { query: 123 },
    { query: 'notes', limit: 0 },
    { query: 'notes', limit: 51 },
    { query: 'notes', limit: 1.5 },
    { query: 'notes', mode: 'unsupported' },
    { query: 'notes', tags: [123] },
    { query: 'notes', starred: 'true' },
  ])('rejects invalid required fields and constrained arguments: %j', async (input) => {
    await expect(asSchema(searchNotesTool.inputSchema).validate!(input)).resolves.toMatchObject({
      success: false,
    });
  });

  it('converts every enabled tool to provider JSON Schema', async () => {
    for (const [name, definition] of Object.entries(agentTools)) {
      const schema = await asSchema<unknown>(definition.inputSchema).jsonSchema;

      expect(schema, `${name} must remain a provider object schema`).toMatchObject({
        type: 'object',
        properties: expect.any(Object),
        additionalProperties: false,
      });
    }
  });

  it('retains search constraints, descriptions and required fields in provider JSON Schema', async () => {
    const schema = await asSchema(searchNotesTool.inputSchema).jsonSchema;

    expect(schema).toMatchObject({
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'The search query' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 10,
          description: 'Max results (default 10)',
        },
        mode: { type: 'string', enum: ['hybrid', 'fts', 'semantic'], default: 'hybrid' },
        tags: { type: 'array', items: { type: 'string' } },
      },
    });
  });
});
