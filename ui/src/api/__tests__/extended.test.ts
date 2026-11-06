import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../client';
import { createExtendedApi } from '../extended';

describe('extended metadata label retries', () => {
  it.each(['addMetadataLabel', 'removeMetadataLabel'] as const)('opts %s into retries for its full tag-set replacement', async (method) => {
    const client = { get: vi.fn().mockResolvedValue({ tags: ['keep', 'target'] }), put: vi.fn() };
    const api = createExtendedApi(client as unknown as ApiClient);
    await api[method]('123', 'target');
    expect(client.put).toHaveBeenCalledWith('/notes/123/tags', {
      tags: method === 'addMetadataLabel' ? ['keep', 'target'] : ['keep'],
    }, undefined, { idempotent: true });
  });
});
