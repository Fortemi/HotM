import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import producerFixtures from '@/api/contracts/fortemi-producer-event-fixtures.json';
import authFixture from '@/api/contracts/system-compatibility-auth.json';
import tenantContract from '@/api/contracts/fortemi-me-tenant-contract.json';
type MemoryContext = { name: string; schema_name: string };

const mocks = vi.hoisted(() => ({ preflight: vi.fn(), context: vi.fn(), me: vi.fn() }));
vi.mock('@/api', () => ({ api: {
  compatibilityGate: { preflight: mocks.preflight },
  client: { get: mocks.me },
  archives: { context: mocks.context },
} }));
vi.mock('@/lib/tauri', () => ({
  getCachedConfig: () => null, isTauri: () => false, getHostAdapter: () => null,
  getTauriFetch: () => fetch,
}));

const tenant = '11111111-1111-4111-8111-111111111111';
const communityTenant = '00000000-0000-0000-0000-000000000000';
const principal = (tenantId: string) => ({
  tenant_id: tenantId, iss: 'https://fortemi.example', sub: 'authenticated-user',
  kind: 'user', credential_class: 'bearer', scopes: ['read'],
  email_verified: false, email_unverified: false,
});
type Stream = { controller: ReadableStreamDefaultController<Uint8Array>; headers: Headers; signal: AbortSignal };
let streams: Stream[];
let service: typeof import('../websocket').default;
let select: typeof import('@/api/memory-context').setActiveMemory;
let setToken: typeof import('@/api/auth-context').setApiBearerToken;
let setTenant: typeof import('@/api/auth-context').setActiveTenantId;
let unsubscribe: (() => void) | undefined;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
const archive = (name: string, schema = `owned_${name}`) => ({ name, schema_name: schema }) as MemoryContext;
const received = vi.fn();
const eventId = (label: string) => '018f7d2d-0000-7000-8000-' +
  (['bad-name', 'bad-tenant', 'accepted', 'old-progress', 'new-note', 'default-note'].indexOf(label) + 1).toString(16).padStart(12, '0');

function emit(stream: Stream, label: string, schema: string, tenantId: string | null = tenant, type = 'note.updated', metadata?: { archive_name: string; archive_schema: string }) {
  const id = eventId(label);
  const value: Record<string, unknown> = structuredClone(producerFixtures.cases.find(c => c.eventType === type)!.envelope);
  Object.assign(value, { event_id: id, memory: schema, ...metadata });
  if (tenantId) value.tenant_id = tenantId;
  else delete value.tenant_id;
  stream.controller.enqueue(new TextEncoder().encode(`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(value)}\n\n`));
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubEnv('VITE_DISABLE_WEBSOCKET', 'false');
  localStorage.clear();
  streams = [];
  unsubscribe = undefined;
  mocks.preflight.mockResolvedValue({ auth: { required: true, mode: 'hosted_oauth', tenant_context_available: true } });
  mocks.me.mockImplementation(async () => {
    const { getApiBearerToken } = await import('@/api/auth-context');
    if (!getApiBearerToken()) {
      const { ApiError } = await import('@/api/errors');
      throw new ApiError('Authentication required', 401);
    }
    return principal(tenant);
  });
  mocks.context.mockImplementation(async () => {
    const { getActiveMemory } = await import('@/api/memory-context');
    const name = getActiveMemory();
    return name ? archive(name) : archive('public', 'public');
  });
  fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      const signal = init!.signal as AbortSignal;
      streams.push({ controller, headers: new Headers(init!.headers), signal });
      signal.addEventListener('abort', () => controller.close(), { once: true });
    } });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  ({ setActiveMemory: select } = await import('@/api/memory-context'));
  ({ setApiBearerToken: setToken, setActiveTenantId: setTenant } = await import('@/api/auth-context'));
  setToken('synthetic-session');
  setTenant(tenant);
  service = (await import('../websocket')).default;
});

afterEach(async () => {
  service.close();
  unsubscribe?.();
  await vi.advanceTimersByTimeAsync(0);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe('application realtime archive context', () => {
  it('consumes the pinned producer /me tenant contract', () => {
    expect(tenantContract.operation).toMatchObject({ path: '/api/v1/me', method: 'get', operationId: 'me' });
    expect(tenantContract.responseSchema.required).toContain('tenant_id');
    expect(tenantContract.responseSchema.properties.tenant_id).toMatchObject({ type: 'string', format: 'uuid' });
    expect(tenantContract.operation.security).toEqual([{ bearerAuth: [] }]);
    expect(tenantContract.operation.responses['401'].description).toContain('Authentication required');
  });

  it.each([
    { name: 'public', schema: 'public', legacy: false },
    { name: 'research', schema: 'archive_research', legacy: false },
    { name: 'public', schema: 'public', legacy: true },
    { name: 'research', schema: 'archive_research', legacy: true },
  ])('binds community bearer events for $name (legacy=$legacy) and replays them', async ({ name, schema, legacy }) => {
    setTenant(null);
    mocks.me.mockResolvedValue(principal(communityTenant));
    if (name !== 'public') select(name);
    mocks.preflight.mockResolvedValue({ auth: { required: true, mode: 'oauth', tenant_context_available: false } });
    mocks.context.mockResolvedValue(archive(name, schema));
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(mocks.context).toHaveBeenCalledOnce();
    expect(streams[0].headers.get('X-Fortemi-Memory')).toBe(name);
    const metadata = legacy ? undefined : { archive_name: name, archive_schema: schema };
    emit(streams[0], 'accepted', schema, communityTenant, 'note.updated', metadata);
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    expect(service.getConnectionState()).toBe('connected');
    expect(received.mock.calls[0][0]).toMatchObject({ type: 'NoteUpdated', memory: schema, tenant_id: communityTenant });
    if (!legacy) expect(received.mock.calls[0][0]).toMatchObject(metadata!);
    streams[0].controller.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(streams[1].headers.get('Last-Event-ID')).toBe(eventId('accepted'));
    emit(streams[1], 'new-note', schema, communityTenant, 'note.updated', metadata);
    expect(mocks.me).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
    expect(service.getReplayCursor()).toBe(eventId('new-note'));
  });

  it.each(['hosted_oauth', 'external_oidc'] as const)('delivers unattributed controls through the actual %s EventsClient', async mode => {
    vi.stubGlobal('WebSocket', class extends WebSocket { static readonly OPEN = 1; });
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes[mode] });
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(mocks.me).toHaveBeenCalledTimes(mode === 'hosted_oauth' ? 0 : 1);
    const resync = vi.fn();
    const stopResync = service.subscribeResync(resync);
    try {
      const frame = (id: string, type: string, scope = {}) =>
        `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, dropped_count: 7, ...scope })}\n\n`;
      streams[0].controller.enqueue(new TextEncoder().encode(
        frame('resync', 'resync_required') + frame('lagged', 'events.lagged')
        + frame('foreign-tenant', 'resync_required', { tenant_id: '22222222-2222-4222-8222-222222222222' })
        + frame('foreign-archive', 'events.lagged', { archive_schema: 'archive_other' }),
      ));
      await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
      expect(received.mock.calls.map(([event]) => event.type)).toEqual(['ResyncRequired', 'EventsLagged']);
      expect(resync.mock.calls).toEqual([['resync_required', undefined], ['events_lagged', 7]]);
      expect(service.getReplayCursor()).toBe('lagged');
    } finally {
      stopResync();
    }
  });

  it.each([true, undefined])('rejects unbound hosted bearer events regardless of tenantless metadata (%s)', async tenantContext => {
    setTenant(null);
    mocks.preflight.mockResolvedValue({ auth: { required: true, mode: 'hosted_oauth', tenant_context_available: tenantContext } });
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(service.getConnectionState()).toBe('auth-required'));
    expect(mocks.context).not.toHaveBeenCalled();
    expect(received).not.toHaveBeenCalled();
    expect(service.getReplayCursor()).toBeNull();
  });

  it.each([
    { name: 'public', schema: 'public' },
    { name: 'research', schema: 'archive_research' },
  ])('preserves anonymous tenantless $name live/replay without calling /me', async ({ name, schema }) => {
    setToken(null);
    setTenant(null);
    if (name !== 'public') select(name);
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes.anonymous_local });
    mocks.context.mockResolvedValue(archive(name, schema));
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(mocks.me).not.toHaveBeenCalled();
    // The default anonymous selection was unscoped at 6c2c8c9.
    expect(mocks.context).toHaveBeenCalledTimes(name === 'public' ? 0 : 1);
    expect(streams[0].headers.has('Authorization')).toBe(false);
    emit(streams[0], 'accepted', schema, null);
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    emit(streams[0], 'bad-tenant', schema, tenant);
    if (name !== 'public') emit(streams[0], 'bad-name', 'other', null);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.getReplayCursor()).toBe(eventId('accepted'));
    streams[0].controller.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(streams[1].headers.get('Last-Event-ID')).toBe(eventId('accepted'));
    expect(streams[1].headers.get('X-Fortemi-Memory')).toBe(name === 'public' ? null : name);
    emit(streams[1], 'new-note', schema, null);
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
    expect(service.getReplayCursor()).toBe(eventId('new-note'));
    expect(mocks.me).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'public', schema: 'public', legacy: false },
    { name: 'public', schema: 'public', legacy: true },
    { name: 'default-notes', schema: 'default_schema', legacy: false },
    { name: 'default-notes', schema: 'default_schema', legacy: true },
  ])('scopes anonymous optional-bearer default $name live/replay (legacy=$legacy) without /me', async ({ name, schema, legacy }) => {
    setToken('optional-stored-bearer');
    setTenant(null);
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes.anonymous_local });
    mocks.context.mockResolvedValue(archive(name, schema));
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(mocks.context).toHaveBeenCalledOnce();
    expect(mocks.me).not.toHaveBeenCalled();
    expect(streams[0].headers.get('Authorization')).toBe('Bearer optional-stored-bearer');
    expect(streams[0].headers.get('X-Fortemi-Memory')).toBe(name);
    const metadata = legacy ? undefined : { archive_name: name, archive_schema: schema };
    const foreignMetadata = legacy ? undefined : { archive_name: 'other', archive_schema: 'archive_other' };
    emit(streams[0], 'bad-name', 'archive_other', null, 'note.updated', foreignMetadata);
    await vi.advanceTimersByTimeAsync(0);
    expect(received).not.toHaveBeenCalled();
    expect(service.getReplayCursor()).toBeNull();
    emit(streams[0], 'accepted', schema, null, 'note.updated', metadata);
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    emit(streams[0], 'bad-name', 'archive_other', null, 'note.updated', foreignMetadata);
    await vi.advanceTimersByTimeAsync(0);
    expect(received).toHaveBeenCalledOnce();
    expect(service.getReplayCursor()).toBe(eventId('accepted'));
    streams[0].controller.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(streams[1].headers.get('Last-Event-ID')).toBe(eventId('accepted'));
    emit(streams[1], 'bad-name', 'archive_other', null, 'note.updated', foreignMetadata);
    await vi.advanceTimersByTimeAsync(0);
    expect(received).toHaveBeenCalledOnce();
    expect(service.getReplayCursor()).toBe(eventId('accepted'));
    emit(streams[1], 'new-note', schema, null, 'note.updated', metadata);
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
    expect(service.getReplayCursor()).toBe(eventId('new-note'));
    expect(mocks.me).not.toHaveBeenCalled();
  });

  it.each(['oauth', 'external_oidc'])('fails closed on anonymous /me 401 in binding-required %s mode', async mode => {
    setToken(null);
    setTenant(null);
    mocks.preflight.mockResolvedValue({ auth: { required: true, mode, tenant_context_available: false } });
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(service.getConnectionState()).toBe('tenant-context-unavailable'));
    expect(mocks.me).toHaveBeenCalledWith('/me');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(received).not.toHaveBeenCalled();
    expect(service.getReplayCursor()).toBeNull();
  });

  it.each([
    { credential: 'OIDC', token: `header.${btoa(JSON.stringify({ iss: 'https://idp.example.com', sub: 'user' }))}.signature` },
    { credential: 'PAT', token: 'fortemi_pat_opaque' },
    { credential: 'OIDC tenant hint', token: `header.${btoa(JSON.stringify({ 'fortemi:tenant_id': '22222222-2222-4222-8222-222222222222' }))}.signature` },
  ])('binds external $credential live/replay to /me, rejecting missing and mismatched tenants', async ({ token }) => {
    setToken(token);
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes.external_oidc });
    mocks.context.mockResolvedValue(archive('public', 'public'));
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(mocks.me).toHaveBeenCalledWith('/me');
    expect(streams[0].headers.get('Authorization')).toBe(`Bearer ${token}`);
    emit(streams[0], 'bad-tenant', 'public', '22222222-2222-4222-8222-222222222222');
    emit(streams[0], 'bad-name', 'public', null);
    await vi.advanceTimersByTimeAsync(0);
    expect(received).not.toHaveBeenCalled();
    expect(service.getReplayCursor()).toBeNull();
    emit(streams[0], 'accepted', 'public');
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    streams[0].controller.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.me).toHaveBeenCalledTimes(2);
    expect(streams[1].headers.get('Last-Event-ID')).toBe(eventId('accepted'));
    emit(streams[1], 'bad-tenant', 'public', '22222222-2222-4222-8222-222222222222');
    emit(streams[1], 'bad-name', 'public', null);
    await vi.advanceTimersByTimeAsync(0);
    expect(received).toHaveBeenCalledOnce();
    expect(service.getReplayCursor()).toBe(eventId('accepted'));
    emit(streams[1], 'new-note', 'public');
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
    expect(service.getConnectionState()).toBe('connected');
  });

  it('compares verified tenant bytes without normalizing case', async () => {
    setToken('external-session');
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes.external_oidc });
    const exactTenant = 'ABCDEFAB-1234-4567-89AB-ABCDEFABCDEF';
    mocks.me.mockResolvedValue({ tenant_id: exactTenant });
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    emit(streams[0], 'bad-tenant', 'public', exactTenant.toLowerCase());
    await vi.advanceTimersByTimeAsync(0);
    expect(received).not.toHaveBeenCalled();
    emit(streams[0], 'accepted', 'public', exactTenant);
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
  });

  it.each([
    undefined, null, {}, { tenant_id: null }, { tenant_id: '' },
    { tenant_id: 42 }, { tenant_id: {} }, { tenant_id: 'not-a-uuid' },
    { tenant_id: ` ${tenant}` }, { tenant_id: `${tenant}\n` },
    { tenant_id: tenant.replace(/-/g, '') },
  ])('fails closed on absent or malformed /me tenant (%j)', async principal => {
    setToken('external-session');
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes.external_oidc });
    mocks.me.mockResolvedValue(principal);
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(service.getConnectionState()).toBe('tenant-context-unavailable'));
    const lateSubscriber = service.subscribe(vi.fn());
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.me).toHaveBeenCalledOnce();
    expect(service.getConnectionState()).toBe('tenant-context-unavailable');
    expect(service.getConnectionStatus()).toBe(false);
    expect(service.getTransportMode()).toBe('none');
    expect(service.getReplayCursor()).toBeNull();
    expect(mocks.context).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(received).not.toHaveBeenCalled();
    lateSubscriber();
  });

  it.each([401, 403, 404, 503])('fails closed on /me failure %s', async status => {
    setToken('external-session');
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes.external_oidc });
    const { ApiError } = await import('@/api/errors');
    mocks.me.mockRejectedValue(new ApiError('private upstream detail', status));
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(service.getConnectionState()).toBe('tenant-context-unavailable'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(received).not.toHaveBeenCalled();
  });

  it('rebinds after identity changes and never reuses a previous identity on lookup failure', async () => {
    setToken('external-one');
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes.external_oidc });
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    emit(streams[0], 'accepted', 'public');
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    const secondTenant = '22222222-2222-4222-8222-222222222222';
    mocks.me.mockResolvedValue({ tenant_id: secondTenant });
    setToken('external-two');
    expect(streams[0].signal.aborted).toBe(true);
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    expect(mocks.me).toHaveBeenCalledTimes(2);
    expect(streams[1].headers.has('Last-Event-ID')).toBe(false);
    emit(streams[1], 'bad-tenant', 'public', tenant);
    await vi.advanceTimersByTimeAsync(0);
    expect(received).toHaveBeenCalledOnce();
    emit(streams[1], 'new-note', 'public', secondTenant);
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
    mocks.me.mockRejectedValue(new Error('unavailable'));
    setToken('external-three');
    await vi.waitFor(() => expect(service.getConnectionState()).toBe('tenant-context-unavailable'));
    expect(streams).toHaveLength(2);
    expect(service.getReplayCursor()).toBeNull();
  });

  it('ignores /me responses from replaced identities even when they finish last', async () => {
    setToken('external-one');
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes.external_oidc });
    let finish!: (value: unknown) => void;
    mocks.me.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(mocks.me).toHaveBeenCalledOnce());
    const secondTenant = '22222222-2222-4222-8222-222222222222';
    mocks.me.mockResolvedValue({ tenant_id: secondTenant });
    setToken('external-two');
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    finish({ tenant_id: tenant });
    await vi.advanceTimersByTimeAsync(0);
    expect(streams).toHaveLength(1);
    emit(streams[0], 'accepted', 'public', secondTenant);
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
  });

  it('gates new subscribers after an identity change until its binding completes', async () => {
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes.external_oidc });
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    emit(streams[0], 'accepted', 'public');
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    let finish!: (value: unknown) => void;
    mocks.me.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    setToken('replacement-identity');
    await vi.waitFor(() => expect(mocks.me).toHaveBeenCalledTimes(2));
    const late = vi.fn();
    const stop = service.subscribe(late);
    await vi.advanceTimersByTimeAsync(0);
    expect(streams[0].signal.aborted).toBe(true);
    expect(streams).toHaveLength(1);
    expect(service.getReplayCursor()).toBeNull();
    const nextTenant = '22222222-2222-4222-8222-222222222222';
    finish(principal(nextTenant));
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    expect(streams[1].headers.has('Last-Event-ID')).toBe(false);
    emit(streams[1], 'bad-tenant', 'public', tenant);
    await vi.advanceTimersByTimeAsync(0);
    expect(late).not.toHaveBeenCalled();
    expect(received).toHaveBeenCalledOnce();
    expect(service.getReplayCursor()).toBeNull();
    emit(streams[1], 'new-note', 'public', nextTenant);
    await vi.waitFor(() => expect(late).toHaveBeenCalledOnce());
    stop();
  });

  it('stops before replay when /me fails on reconnect', async () => {
    setToken('external-session');
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes.external_oidc });
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    mocks.me.mockRejectedValue(new Error('unavailable'));
    streams[0].controller.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.getConnectionState()).toBe('tenant-context-unavailable');
    await vi.advanceTimersByTimeAsync(5000);
    expect(streams).toHaveLength(1);
    expect(received).not.toHaveBeenCalled();
  });

  it('clears the replay cursor if the verified tenant changes on reconnect', async () => {
    setToken('external-session');
    mocks.preflight.mockResolvedValue({ auth: authFixture.modes.external_oidc });
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    emit(streams[0], 'accepted', 'public');
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    const secondTenant = '22222222-2222-4222-8222-222222222222';
    mocks.me.mockResolvedValue({ tenant_id: secondTenant });
    streams[0].controller.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(streams[1].headers.has('Last-Event-ID')).toBe(false);
    emit(streams[1], 'bad-tenant', 'public');
    await vi.advanceTimersByTimeAsync(0);
    expect(received).toHaveBeenCalledOnce();
    emit(streams[1], 'new-note', 'public', secondTenant);
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
  });

  it.each(['token', 'tenant', 'other-tab-token', 'other-tab-memory', 'endpoint'])('replaces streams after %s changes', async change => {
    select('research');
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    emit(streams[0], 'accepted', 'owned_research');
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    if (change === 'token') setToken('replacement-session');
    if (change === 'tenant') setTenant('22222222-2222-4222-8222-222222222222');
    if (change === 'endpoint') {
      const { setDataApiEndpoint } = await import('@/api/data-context');
      setDataApiEndpoint('https://server-b.example/api/v1');
    }
    if (change === 'other-tab-token') {
      localStorage.setItem('hotm_api_bearer_token', 'replacement-session');
      window.dispatchEvent(new StorageEvent('storage', { key: 'hotm_api_bearer_token', storageArea: localStorage }));
    }
    if (change === 'other-tab-memory') {
      localStorage.setItem('hotm_active_memory', 'second');
      window.dispatchEvent(new StorageEvent('storage', { key: 'hotm_active_memory', storageArea: localStorage }));
    }
    expect(streams[0].signal.aborted).toBe(true);
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    if (change === 'endpoint') expect(String(fetchMock.mock.calls[1][0])).toContain('https://server-b.example/api/v1/events');
    expect(streams[1].headers.has('Last-Event-ID')).toBe(false);
    expect(streams[1].headers.get('Authorization')).toBe(
      change.includes('token') ? 'Bearer replacement-session' : 'Bearer synthetic-session');
    expect(streams[1].headers.get('X-Fortemi-Memory')).toBe(change === 'other-tab-memory' ? 'second' : 'research');
    expect(service.getReplayCursor()).toBeNull();
  });

  it('aborts the current authenticated stream on logout', async () => {
    select('research');
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    setToken(null);
    expect(streams[0].signal.aborted).toBe(true);
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    expect(streams[1].headers.has('Authorization')).toBe(false);
  });

  it('uses request names, accepts only canonical schema events, and keeps cursors scoped', async () => {
    select('research');
    mocks.context.mockResolvedValue(archive('research', 'unrelated_schema'));
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(streams[0].headers.get('X-Fortemi-Memory')).toBe('research');
    expect(streams[0].headers.get('Authorization')).toBe('Bearer synthetic-session');
    expect(mocks.me).not.toHaveBeenCalled();
    emit(streams[0], 'bad-name', 'research');
    emit(streams[0], 'bad-tenant', 'unrelated_schema', '22222222-2222-4222-8222-222222222222');
    await vi.advanceTimersByTimeAsync(0);
    expect(received).not.toHaveBeenCalled();
    expect(service.getReplayCursor()).toBeNull();
    emit(streams[0], 'accepted', 'unrelated_schema');
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    expect(received.mock.calls[0][0]).toMatchObject({ type: 'NoteUpdated', memory: 'unrelated_schema', tenant_id: tenant });
    expect(service.getReplayCursor()).toBe(eventId('accepted'));
    streams[0].controller.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(streams).toHaveLength(2);
    expect(streams[1].headers.get('Last-Event-ID')).toBe(eventId('accepted'));
    expect(streams[1].headers.get('X-Fortemi-Memory')).toBe('research');
  });

  it('replaces a selected archive stream and drops pending coalesced events and its cursor', async () => {
    select('first');
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    emit(streams[0], 'old-progress', 'owned_first', tenant, 'job.progress');
    await vi.advanceTimersByTimeAsync(0);
    select('second');
    expect(streams[0].signal.aborted).toBe(true);
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    expect(streams[1].headers.get('X-Fortemi-Memory')).toBe('second');
    expect(streams[1].headers.has('Last-Event-ID')).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(received).not.toHaveBeenCalled();
    emit(streams[1], 'new-note', 'owned_second');
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
  });

  it('ignores a replaced archive lookup even when it resolves last', async () => {
    let finish!: (value: MemoryContext) => void;
    mocks.context.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    select('first');
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(mocks.context).toHaveBeenCalledOnce());
    select('second');
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    finish(archive('first'));
    await vi.advanceTimersByTimeAsync(0);
    expect(streams).toHaveLength(1);
    expect(streams[0].headers.get('X-Fortemi-Memory')).toBe('second');
  });

  it('never starts a stream after closing during compatibility admission', async () => {
    let finish!: (value: unknown) => void;
    mocks.preflight.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    unsubscribe = service.subscribe(received);
    service.close();
    finish({ auth: { required: true, mode: 'hosted' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.context).toHaveBeenCalledTimes(0);
  });

  it.each([true, false])('resolves default selection (configured=%s) before connecting', async configured => {
    mocks.context.mockResolvedValue(configured ? archive('default-notes', 'default_schema') : archive('public', 'public'));
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(streams[0].headers.get('X-Fortemi-Memory')).toBe(configured ? 'default-notes' : 'public');
    emit(streams[0], 'default-note', configured ? 'default_schema' : 'public');
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
  });

  it.each([401, 403, 404, 503])('fails closed on archive lookup error %s', async status => {
    const { ApiError: CurrentApiError } = await import('@/api/errors');
    select('research');
    mocks.context.mockRejectedValue(new CurrentApiError('private upstream detail', status));
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(mocks.context).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(service.getConnectionState()).toBe([401, 403].includes(status) ? 'auth-required' : 'disconnected');
    expect(mocks.context).toHaveBeenCalledOnce();
  });

  it('rejects a schema-less archive without guessing from its name', async () => {
    select('research');
    mocks.context.mockResolvedValue({ name: 'research' });
    unsubscribe = service.subscribe(received);
    await vi.waitFor(() => expect(service.getConnectionState()).toBe('incompatible'));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
