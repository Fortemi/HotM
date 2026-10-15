import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  createEventsClient,
  DEFAULT_SSE_TYPE_PREFIXES,
  eventMatchesRealtimeContext,
  FORTEMI_SSE_EVENT_TYPES,
  type EventsClientStatus,
} from '@/api/events';
import eventCatalog from '@/api/contracts/fortemi-event-catalog.json';
import asyncApiFixtures from '@/api/contracts/fortemi-asyncapi-event-fixtures.json';
import producerFixtures from '@/api/contracts/fortemi-producer-event-fixtures.json';
import { normalizeTransportEvent } from '@/services/realtimeEventBus';

type Listener = (event: MessageEvent) => void;

class MockEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances: MockEventSource[] = [];
  url: string;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: Listener) {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  emitTyped(type: string, payload: unknown, lastEventId = '') {
    const listeners = this.listeners.get(type) ?? [];
    const evt = { data: JSON.stringify(payload), lastEventId } as MessageEvent;
    listeners.forEach((listener) => listener(evt));
  }

  close() {
    this.readyState = 2;
  }
}

describe('events client replay handling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource as unknown as typeof EventSource);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(producerFixtures.cases)('decodes producer $eventType through EventSource', ({ eventType, legacyType, envelope }) => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000/api/v1');
    client.subscribe(handler);
    MockEventSource.instances[0].emitTyped(eventType, envelope, envelope.event_id);
    expect(handler).toHaveBeenCalledOnce();
    const event = normalizeTransportEvent(handler.mock.calls[0][0]);
    expect(event.type).not.toBe('Unknown');
    expect(event.raw_event_type).toBe(eventType);
    expect(event.payload_type).toBe(legacyType);
    const { payload, event_type: _eventType, ...metadata } = envelope;
    expect(event.raw_event).toEqual({ ...payload, ...metadata, type: eventType, event_type: eventType, payload_type: legacyType });
    expect(client.replayCursor).toBe(envelope.event_id);
    client.close();
  });

  it.each(producerFixtures.cases)('decodes producer $eventType through fetch SSE framing', async ({ eventType, legacyType, envelope }) => {
    const frame = `id: ${envelope.event_id}\nevent: ${eventType}\ndata: ${JSON.stringify(envelope)}\n\n`;
    const encoder = new TextEncoder();
    const bytes = encoder.encode(frame);
    // Split inside the data field to exercise the production streaming parser.
    const split = frame.indexOf('data: ') + 13;
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(bytes.slice(0, split));
      controller.enqueue(bytes.slice(split));
      controller.close();
    } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })));
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000/api/v1', { preferFetch: true });
    client.subscribe(handler);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    const event = normalizeTransportEvent(handler.mock.calls[0][0]);
    expect(event.type).not.toBe('Unknown');
    const { payload, event_type: _eventType, ...metadata } = envelope;
    expect(event.raw_event).toEqual({ ...payload, ...metadata, type: eventType, event_type: eventType, payload_type: legacyType });
    expect(client.replayCursor).toBe(envelope.event_id);
    client.close();
  });

  it('keeps credentials and replay state out of local EventSource URLs', () => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000/api/v1');
    client.subscribe(handler);

    const first = MockEventSource.instances[0];
    expect(first.url).toContain('/api/v1/events');

    first.onmessage?.({ data: JSON.stringify({ type: 'NoteUpdated', event_id: 'evt-42' }), lastEventId: '' } as MessageEvent);
    // Simulate permanent close (readyState=CLOSED) so client reconnects manually
    first.readyState = 2;
    first.onerror?.();
    vi.advanceTimersByTime(2000);

    const second = MockEventSource.instances[1];
    expect(second.url).not.toContain('last_event_id');
    expect(second.url).not.toContain('token');
    expect(client.replayCursor).toBe('evt-42');
  });

  it('reconnects authenticated fetch SSE with header-only context and replay cursor', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(
        'id: evt-42\nevent: note.updated\ndata: {"event_type":"note.updated","memory":"research","tenant_id":"tenant-a","payload":{"type":"NoteUpdated","note_id":"n-1"}}\n\n',
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ))
      .mockImplementationOnce(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000/api/v1', {
      authorization: 'Bearer fixture-token',
      memory: 'research',
      tenantId: 'tenant-a',
      preferFetch: true,
    });
    client.subscribe(handler);

    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstUrl = String(fetchMock.mock.calls[0][0]);
    const firstHeaders = new Headers(fetchMock.mock.calls[0][1]?.headers);
    const reconnectHeaders = new Headers(fetchMock.mock.calls[1][1]?.headers);
    expect(firstUrl).not.toContain('token');
    expect(firstUrl).not.toContain('memory');
    expect(firstHeaders.get('Authorization')).toBe('Bearer fixture-token');
    expect(firstHeaders.get('X-Fortemi-Memory')).toBe('research');
    expect(reconnectHeaders.get('Last-Event-ID')).toBe('evt-42');
    client.close();
  });

  it.each(['hosted', '/me-bound'])('delivers unscoped transport controls after %s binding on live and replay', async session => {
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(
      new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); } }),
    ));
    vi.stubGlobal('fetch', fetchMock);
    let finish!: (tenant: string) => void;
    const rebindTenant = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000/api/v1', {
      authorization: 'Bearer fixture-token', memory: 'research', memorySchema: 'archive_research',
      tenantId: session === 'hosted' ? 'tenant-a' : null, allowTenantless: false,
      ...(session === '/me-bound' ? { rebindTenant } : {}),
    });
    const emit = (index: number, type: string, id: string, scope = {}) => streams[index].enqueue(
      new TextEncoder().encode(`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...scope })}\n\n`),
    );
    client.subscribe(handler);
    if (session === '/me-bound') {
      expect(fetchMock).not.toHaveBeenCalled();
      expect(handler).not.toHaveBeenCalled();
      expect(client.replayCursor).toBeNull();
      finish('tenant-a');
    }
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    for (const [index, type] of ['resync_required', 'events.lagged'].entries()) {
      emit(0, type, `${type}-unscoped`);
      await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(index * 2 + 1));
      expect(handler.mock.lastCall?.[0]).toMatchObject({ type });
      expect(handler.mock.lastCall?.[0].tenant_id).toBeUndefined();
      emit(0, type, `${type}-scoped`, { tenant_id: 'tenant-a', archive_schema: 'archive_research' });
      await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(index * 2 + 2));
      emit(0, type, `${type}-foreign-tenant`, { tenant_id: 'tenant-b' });
      emit(0, type, `${type}-foreign-archive`, { archive_schema: 'archive_other' });
      emit(0, type, `${type}-foreign-memory`, { memory: 'archive_other' });
      await vi.advanceTimersByTimeAsync(0);
      expect(handler).toHaveBeenCalledTimes(index * 2 + 2);
      expect(client.replayCursor).toBe(`${type}-scoped`);
    }
    streams[0].close();
    await vi.advanceTimersByTimeAsync(1000);
    if (session === '/me-bound') {
      expect(rebindTenant).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenCalledOnce();
      finish('tenant-a');
    }
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('Last-Event-ID')).toBe('events.lagged-scoped');
    emit(1, 'resync_required', 'replay-resync');
    emit(1, 'events.lagged', 'replay-lagged');
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(6));
    expect(client.replayCursor).toBe('replay-lagged');
    client.close();
    streams[1].close();
  });

  it('classifies authenticated SSE 401 as auth-required without retrying as a transport outage', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('', { status: 401, statusText: 'Unauthorized' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const statuses: EventsClientStatus[] = [];
    const client = createEventsClient('http://localhost:3000/api/v1', {
      preferFetch: true,
      onStatusChange: (status) => statuses.push(status),
    });

    client.subscribe(vi.fn());

    await vi.waitFor(() => expect(statuses).toContain('auth-required'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(statuses).not.toContain('reconnecting');
    client.close();
  });

  it.each(['null', 'rejection'])('gates subscriptions during binding and after a %s rebind failure', async failure => {
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(
      new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); } }),
    ));
    vi.stubGlobal('fetch', fetchMock);
    let finish!: (tenant: string | null) => void;
    let fail!: (error: Error) => void;
    const rebindTenant = vi.fn(() => new Promise<string | null>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    })).mockResolvedValueOnce('tenant-a');
    const statuses: EventsClientStatus[] = [];
    const handler = vi.fn();
    const lateHandler = vi.fn();
    const client = createEventsClient('http://localhost:3000/api/v1', {
      tenantId: 'tenant-a', rebindTenant,
      onStatusChange: status => statuses.push(status),
    });
    const emit = (index: number, id: string, tenant: string) => streams[index].enqueue(new TextEncoder().encode(
      `id: ${id}\nevent: note.updated\ndata: ${JSON.stringify({
        event_type: 'note.updated', tenant_id: tenant, payload: { type: 'NoteUpdated' },
      })}\n\n`,
    ));
    client.subscribe(handler);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    emit(0, 'accepted', 'tenant-a');
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    streams[0].close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(rebindTenant).toHaveBeenCalledTimes(2);
    client.subscribe(lateHandler);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(client.replayCursor).toBe('accepted');
    if (failure === 'null') finish(null);
    else fail(new Error('lookup unavailable'));
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses[statuses.length - 1]).toBe('tenant-context-unavailable');
    expect(client.replayCursor).toBeNull();
    client.subscribe(vi.fn());
    expect(rebindTenant).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenCalledOnce();
    finish('tenant-b');
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).has('Last-Event-ID')).toBe(false);
    emit(1, 'foreign-old-identity', 'tenant-a');
    emit(1, 'foreign', 'tenant-c');
    await vi.advanceTimersByTimeAsync(0);
    expect(handler).toHaveBeenCalledOnce();
    expect(lateHandler).not.toHaveBeenCalled();
    expect(client.replayCursor).toBeNull();
    emit(1, 'new-identity', 'tenant-b');
    await vi.waitFor(() => expect(lateHandler).toHaveBeenCalledOnce());
    expect(client.replayCursor).toBe('new-identity');
    client.close();
    streams[1].close();
  });

  it.each(['null', 'rejection'])('does not open or deliver control/data frames while binding is pending or fails (%s)', async failure => {
    const frames = ['resync_required', 'events.lagged', 'note.updated'].map(type =>
      `id: ${type}\nevent: ${type}\ndata: ${JSON.stringify({ type, tenant_id: 'previous-tenant' })}\n\n`,
    ).join('');
    const fetchMock = vi.fn().mockResolvedValue(new Response(frames));
    vi.stubGlobal('fetch', fetchMock);
    let finish!: (tenant: string | null) => void;
    let fail!: (error: Error) => void;
    const handler = vi.fn();
    const statuses: EventsClientStatus[] = [];
    const client = createEventsClient('http://localhost:3000/api/v1', {
      tenantId: 'previous-tenant',
      rebindTenant: () => new Promise<string | null>((resolve, reject) => { finish = resolve; fail = reject; }),
      onStatusChange: status => statuses.push(status),
    });
    client.subscribe(handler);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(client.replayCursor).toBeNull();
    if (failure === 'null') finish(null);
    else fail(new Error('binding unavailable'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(statuses).toEqual(['tenant-context-unavailable']);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(client.replayCursor).toBeNull();
    client.close();
  });

  it('waits for the initial binding and discards it if the client is closed', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    let finish!: (tenant: string) => void;
    const rebindTenant = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    const client = createEventsClient('http://localhost:3000/api/v1', { rebindTenant });
    const handler = vi.fn();
    client.subscribe(handler);
    client.subscribe(vi.fn());
    expect(rebindTenant).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    client.close();
    finish('old-identity');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(client.replayCursor).toBeNull();
  });

  it('admits the current tenant only after the initial pending binding completes', async () => {
    const frame = (tenantId: string) => `id: ${tenantId}\nevent: note.updated\ndata: ${JSON.stringify({
      event_type: 'note.updated', tenant_id: tenantId, payload: { type: 'NoteUpdated' },
    })}\n\n`;
    const fetchMock = vi.fn().mockResolvedValue(new Response(frame('foreign') + frame('verified')));
    vi.stubGlobal('fetch', fetchMock);
    let finish!: (tenant: string) => void;
    const rebindTenant = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    const client = createEventsClient('http://localhost:3000/api/v1', { allowTenantless: false, rebindTenant });
    const handler = vi.fn();
    client.subscribe(handler);
    client.subscribe(vi.fn());
    expect(rebindTenant).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(client.replayCursor).toBeNull();
    finish('verified');
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    expect(handler.mock.calls[0][0].tenant_id).toBe('verified');
    expect(client.replayCursor).toBe('verified');
    client.close();
  });

  it.each([undefined, null])('rejects top-level tenant %s despite matching legacy metadata on live and replay', async tenant => {
    const frame = (id: string, tenantId: string | null | undefined) =>
      `id: ${id}\nevent: note.updated\ndata: ${JSON.stringify({
        event_id: id, event_type: 'note.updated', tenant_id: tenantId,
        metadata: { tenant_id: 'tenant-a' }, payload: { type: 'NoteUpdated', tenant_id: 'tenant-a' },
      })}\n\n`;
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(frame('bad-live', tenant) + frame('accepted', 'tenant-a') + frame('bad-live-tail', tenant)))
      .mockResolvedValueOnce(new Response(frame('bad-replay', tenant)))
      .mockImplementation(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000/api/v1', { tenantId: 'tenant-a' });
    client.subscribe(handler);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    expect(client.replayCursor).toBe('accepted');
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('Last-Event-ID')).toBe('accepted');
    expect(handler).toHaveBeenCalledOnce();
    expect(client.replayCursor).toBe('accepted');
    client.close();
  });

  it.each([
    { name: 'public', legacyMemory: null },
    { name: 'research', legacyMemory: null },
    { name: 'research', legacyMemory: 'research' },
    { name: 'research', legacyMemory: 'archive_research' },
  ])('replays tenantless $name events (legacyMemory=$legacyMemory)', async ({ name, legacyMemory }) => {
    const schema = name === 'public' ? 'public' : 'archive_research';
    const envelope = {
      event_type: 'note.created', memory: legacyMemory ?? name,
      ...(!legacyMemory ? { archive_name: name, archive_schema: schema } : {}),
      payload: { type: 'NoteCreated', note_id: 'n-1' },
    };
    const frame = (id: string, scope = schema) =>
      `id: ${id}\nevent: note.created\ndata: ${JSON.stringify({ ...envelope,
        ...(legacyMemory ? { memory: scope === schema ? legacyMemory : scope } : { archive_schema: scope }),
      })}\n\n`;
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(frame('accepted') + frame('foreign', 'archive_other')))
      .mockResolvedValueOnce(new Response(frame('replayed')))
      .mockImplementation(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const handler = vi.fn();
    const statuses: EventsClientStatus[] = [];
    const client = createEventsClient('http://localhost:3000/api/v1', {
      authorization: 'Bearer personal-token', allowTenantless: true,
      memory: name, memorySchema: schema,
      onStatusChange: status => statuses.push(status),
    });
    client.subscribe(handler);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    expect(client.replayCursor).toBe('accepted');
    await vi.advanceTimersByTimeAsync(1000);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler.mock.calls[1][0]).toMatchObject({
      ...(!legacyMemory ? { archive_name: name, archive_schema: schema } : {}),
      memory: legacyMemory ?? name, event_id: 'replayed',
    });
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('Last-Event-ID')).toBe('accepted');
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('X-Fortemi-Memory')).toBe(name);
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('Authorization')).toBe('Bearer personal-token');
    expect(MockEventSource.instances).toHaveLength(0);
    expect(statuses).toContain('connected');
    expect(statuses).not.toContain('auth-required');
    client.close();
  });

  it('rejects attributed events in a tenantless session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      'id: foreign\nevent: note.created\ndata: {"event_type":"note.created","archive_schema":"public","tenant_id":"foreign","payload":{"type":"NoteCreated"}}\n\n',
    )));
    const handler = vi.fn();
    const statuses: EventsClientStatus[] = [];
    const client = createEventsClient('http://localhost:3000/api/v1', {
      authorization: 'Bearer personal-token', allowTenantless: true, memorySchema: 'public',
      onStatusChange: status => statuses.push(status),
    });
    client.subscribe(handler);
    await vi.waitFor(() => expect(statuses).toContain('connected'));
    expect(handler).not.toHaveBeenCalled();
    expect(client.replayCursor).toBeNull();
    client.close();
  });

  it('rejects an unbound hosted stream even when no bearer is present and the server returns 200', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      'id: unbound\nevent: note.created\ndata: {"event_type":"note.created","archive_schema":"public","payload":{"type":"NoteCreated"}}\n\n',
    ));
    vi.stubGlobal('fetch', fetchMock);
    const handler = vi.fn();
    const statuses: EventsClientStatus[] = [];
    const client = createEventsClient('http://localhost:3000/api/v1', {
      allowTenantless: false, onStatusChange: status => statuses.push(status),
    });
    client.subscribe(handler);
    await vi.waitFor(() => expect(statuses).toContain('auth-required'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(handler).not.toHaveBeenCalled();
    expect(client.replayCursor).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(statuses).not.toContain('connected');
    client.close();
  });

  it('allows a new authenticated subscription to resume realtime after auth-required', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 401, statusText: 'Unauthorized' }))
      .mockResolvedValueOnce(new Response(
        'id: evt-reauth\nevent: queue.status\ndata: {"event_type":"queue.status","tenant_id":"tenant-a","payload":{"type":"QueueStatus","total_jobs":1}}\n\n',
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ));
    vi.stubGlobal('fetch', fetchMock);

    const unauthorizedStatuses: EventsClientStatus[] = [];
    const unauthorizedClient = createEventsClient('http://localhost:3000/api/v1', {
      preferFetch: true,
      onStatusChange: (status) => unauthorizedStatuses.push(status),
    });
    unauthorizedClient.subscribe(vi.fn());
    await vi.waitFor(() => expect(unauthorizedStatuses).toContain('auth-required'));
    unauthorizedClient.close();

    const authorizedStatuses: EventsClientStatus[] = [];
    const handler = vi.fn();
    const authorizedClient = createEventsClient('http://localhost:3000/api/v1', {
      authorization: 'Bearer fresh-session-token',
      tenantId: 'tenant-a',
      preferFetch: true,
      onStatusChange: (status) => authorizedStatuses.push(status),
    });
    authorizedClient.subscribe(handler);

    await vi.waitFor(() => expect(handler).toHaveBeenCalledWith(expect.objectContaining({
      type: 'queue.status',
      event_id: 'evt-reauth',
      total_jobs: 1,
    })));

    const authorizedHeaders = new Headers(fetchMock.mock.calls[1][1]?.headers);
    expect(authorizedStatuses).toContain('connected');
    expect(authorizedHeaders.get('Authorization')).toBe('Bearer fresh-session-token');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    authorizedClient.close();
  });

  it.each([401, 403, 200])('contacts the server but never dispatches unbound authenticated events (%s)', async (status) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      'event: note.created\ndata: {"type":"note.created","tenant_id":"tenant-b"}\n\n', { status },
    ));
    vi.stubGlobal('fetch', fetchMock);
    const handler = vi.fn();
    const statuses: EventsClientStatus[] = [];
    const client = createEventsClient('http://localhost:3000/api/v1', {
      authorization: 'Bearer unbound-test-token', preferFetch: true,
      onStatusChange: status => statuses.push(status),
    });
    client.subscribe(handler);
    await vi.waitFor(() => expect(statuses).toContain('auth-required'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(handler).not.toHaveBeenCalled();
    expect(statuses).not.toContain('connected');
    expect(statuses).not.toContain('reconnecting');
    client.close();
  });

  it('normalizes base URLs that already include /api/v1', () => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000/api/v1');
    client.subscribe(handler);

    const first = MockEventSource.instances[0];
    expect(first.url).toContain('/api/v1/events');
    expect(first.url).not.toContain('/api/v1/api/v1/events');
  });

  it('registers every exact Fortemi event type from the pinned catalog', () => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000');
    client.subscribe(handler);

    const es = MockEventSource.instances[0];
    expect([...FORTEMI_SSE_EVENT_TYPES].sort()).toEqual(
      [...eventCatalog.eventTypes].sort(),
    );
    eventCatalog.eventTypes.forEach((type) => {
      es.emitTyped(type, { event_type: type, payload: { type: 'QueueStatus' } });
    });
    expect(handler).toHaveBeenCalledTimes(eventCatalog.eventTypes.length);
  });

  it('unwraps the canonical EventEnvelope and preserves top-level metadata', () => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000');
    client.subscribe(handler);

    const es = MockEventSource.instances[0];
    // Emit an envelope-wrapped event
    es.emitTyped('note.created', {
      event_id: 'evt-1',
      event_type: 'note.created',
      occurred_at: '2026-07-17T12:00:00Z',
      memory: 'mem-xyz',
      archive_name: 'Research Notes',
      archive_schema: 'mem-xyz',
      tenant_id: 'tenant-1',
      actor: { kind: 'user', id: 'user-abc', name: 'Ada' },
      entity_type: 'note',
      entity_id: 'n-1',
      correlation_id: 'corr-123',
      causation_id: 'cause-123',
      payload_version: 1,
      payload: {
        type: 'NoteCreated',
        note_id: 'n-1',
        title: 'Test Note',
      },
    });

    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'note.created',
        event_type: 'note.created',
        event_id: 'evt-1',
        note_id: 'n-1',
        title: 'Test Note',
        actor: { kind: 'user', id: 'user-abc', name: 'Ada' },
        memory: 'mem-xyz',
        archive_name: 'Research Notes',
        archive_schema: 'mem-xyz',
        tenant_id: 'tenant-1',
        entity_type: 'note',
        entity_id: 'n-1',
        correlation_id: 'corr-123',
        causation_id: 'cause-123',
        occurred_at: '2026-07-17T12:00:00Z',
        payload_version: 1,
      })
    );
  });

  it('passes through flat legacy WebSocket events unchanged', () => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000');
    client.subscribe(handler);

    const es = MockEventSource.instances[0];
    // Legacy flat format (WebSocket style)
    es.onmessage?.({
      data: JSON.stringify({ type: 'NoteUpdated', note_id: 'n-2', title: 'Flat' }),
      lastEventId: '',
    } as MessageEvent);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'NoteUpdated', note_id: 'n-2', title: 'Flat' })
    );
  });

  it('subscribes to all producer events when no explicit filter is requested', () => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000');
    client.subscribe(handler);

    const es = MockEventSource.instances[0];
    expect(es.url).not.toContain('types=');
    expect([...DEFAULT_SSE_TYPE_PREFIXES]).toEqual(eventCatalog.defaultTypePrefixes);
  });

  it('supports custom type prefixes', () => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000', {
      typePrefixes: ['note', 'concept'],
    });
    client.subscribe(handler);

    const es = MockEventSource.instances[0];
    const url = new URL(es.url);
    expect(url.searchParams.get('types')).toBe('note,concept');
  });

  it('uses the producer-owned memory query only for local EventSource fallback', () => {
    const client = createEventsClient('http://localhost:3000', { memory: 'research' });
    client.subscribe(vi.fn());
    const url = new URL(MockEventSource.instances[0].url);
    expect(url.searchParams.get('memory')).toBe('research');
    expect(url.searchParams.has('token')).toBe(false);
  });

  it('rejects events outside the active memory and tenant', () => {
    const context = { memory: 'research', tenantId: 'tenant-a' };
    expect(eventMatchesRealtimeContext({
      type: 'note.updated', memory: 'research', tenant_id: 'tenant-a',
    }, context)).toBe(true);
    expect(eventMatchesRealtimeContext({
      type: 'note.updated', memory: 'other', tenant_id: 'tenant-a',
    }, context)).toBe(false);
    expect(eventMatchesRealtimeContext({
      type: 'note.updated', memory: 'research', tenant_id: 'tenant-b',
    }, context)).toBe(false);
    expect(eventMatchesRealtimeContext({ type: 'resync_required' }, context)).toBe(true);
    expect(eventMatchesRealtimeContext({ type: 'resync_required', tenant_id: 'foreign' }, context)).toBe(false);
    expect(eventMatchesRealtimeContext({ type: 'events.lagged', memory: 'foreign' }, context)).toBe(false);
    expect(eventMatchesRealtimeContext({ type: 'queue.status' }, context)).toBe(false);
  });

  it('prefers archive_schema over legacy memory and preserves legacy fallback', () => {
    const context = { memory: 'research', memorySchema: 'archive_research', tenantId: 'tenant-a' };
    const event = { type: 'note.updated', memory: 'research', archive_name: 'research',
      archive_schema: 'archive_research', tenant_id: 'tenant-a' };
    expect(eventMatchesRealtimeContext(event, context)).toBe(true);
    expect(eventMatchesRealtimeContext({ ...event, archive_schema: 'other' }, context)).toBe(false);
    expect(eventMatchesRealtimeContext({ ...event, tenant_id: 'tenant-b' }, context)).toBe(false);
    expect(eventMatchesRealtimeContext({ ...event, tenant_id: undefined }, context)).toBe(false);
    expect(eventMatchesRealtimeContext({ type: 'note.updated', memory: 'archive_research', tenant_id: 'tenant-a' }, context)).toBe(true);
    expect(eventMatchesRealtimeContext({ ...event, archive_schema: null, memory: 'archive_research' }, context)).toBe(true);
    expect(eventMatchesRealtimeContext({ ...event, type: 'resync_required', archive_schema: 'other' }, context)).toBe(false);
    expect(eventMatchesRealtimeContext({ type: 'note.updated', memory: 'public' }, { memorySchema: 'public' })).toBe(true);
  });

  it('allows legacy request names only for explicitly admitted tenantless events', () => {
    const context = { memory: 'research', memorySchema: 'archive_research', allowTenantless: true };
    const legacy = { type: 'note.updated', memory: 'research' };
    expect(eventMatchesRealtimeContext(legacy, context)).toBe(true);
    expect(eventMatchesRealtimeContext({ ...legacy, memory: 'archive_research' }, context)).toBe(true);
    expect(eventMatchesRealtimeContext({ ...legacy, memory: 'other' }, context)).toBe(false);
    expect(eventMatchesRealtimeContext({ ...legacy, archive_schema: 'other' }, context)).toBe(false);
    expect(eventMatchesRealtimeContext({ ...legacy, archive_schema: '' }, context)).toBe(false);
    expect(eventMatchesRealtimeContext(legacy, { ...context, allowTenantless: false })).toBe(false);
    expect(eventMatchesRealtimeContext(legacy, { ...context, allowTenantless: undefined })).toBe(false);
    expect(eventMatchesRealtimeContext({ ...legacy, tenant_id: 'tenant-a' }, context)).toBe(false);
    expect(eventMatchesRealtimeContext({ ...legacy, tenant_id: 'tenant-a' }, {
      ...context, tenantId: 'tenant-a',
    })).toBe(false);
    expect(eventMatchesRealtimeContext({ type: 'note.updated' }, {
      memorySchema: 'archive_research', allowTenantless: true,
    })).toBe(false);
  });

  it('extracts event_id from envelope payload for replay cursor', () => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000');
    client.subscribe(handler);

    const es = MockEventSource.instances[0];
    es.emitTyped('note.updated', {
      event_id: 'evt-99',
      event_type: 'note.updated',
      payload: { type: 'NoteUpdated', note_id: 'n-3' },
    });

    expect(client.replayCursor).toBe('evt-99');
  });

  it('decodes every generated AsyncAPI positive envelope through the SSE typed-event path', () => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000');
    client.subscribe(handler);

    const es = MockEventSource.instances[0];
    for (const fixture of asyncApiFixtures.cases) {
      es.emitTyped(fixture.sseFrame.event, fixture.envelope, fixture.sseFrame.id);
    }

    expect(handler).toHaveBeenCalledTimes(asyncApiFixtures.cases.length);
    asyncApiFixtures.cases.forEach((fixture, index) => {
      expect(handler.mock.calls[index][0]).toEqual(
        expect.objectContaining({
          type: fixture.eventType,
          event_type: fixture.eventType,
          event_id: fixture.envelope.event_id,
          payload_version: 1,
        }),
      );
    });
  });

  it('preserves unknown canonical SSE envelopes without coercing their payload type', () => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000');
    client.subscribe(handler);

    const es = MockEventSource.instances[0];
    const fixture = asyncApiFixtures.unknownEventCase;
    es.onmessage?.({
      data: JSON.stringify(fixture.envelope),
      lastEventId: fixture.envelope.event_id,
    } as MessageEvent);

    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'future.domain.changed',
        event_type: 'future.domain.changed',
        important: 'preserve me',
        nested: { value: 7 },
      }),
    );
  });

  it('decodes malformed known SSE frames without normalizing them into known realtime types', () => {
    const handler = vi.fn();
    const client = createEventsClient('http://localhost:3000');
    client.subscribe(handler);

    const es = MockEventSource.instances[0];
    for (const mutation of asyncApiFixtures.negativeMutations) {
      es.emitTyped(mutation.eventType, mutation.envelope, mutation.envelope.event_id);
    }

    expect(handler).toHaveBeenCalledTimes(asyncApiFixtures.negativeMutations.length);
    for (const [index, mutation] of asyncApiFixtures.negativeMutations.entries()) {
      const decoded = handler.mock.calls[index][0];
      const normalized = normalizeTransportEvent(decoded);
      expect(normalized.type, `sse:${mutation.eventType}:${mutation.mutation}`).toBe('Unknown');
      expect(normalized.raw_event_type).toBe(mutation.eventType);
    }
  });

  it('stops native retries when an established session expires', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 200 }))
      .mockResolvedValueOnce(new Response('', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const statuses: EventsClientStatus[] = [];
    const client = createEventsClient('http://localhost:3000/api/v1', {
      onStatusChange: (status) => statuses.push(status),
    });
    client.subscribe(vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    const source = MockEventSource.instances[0];
    source.readyState = MockEventSource.OPEN;
    source.onopen?.();
    source.readyState = MockEventSource.CONNECTING;
    source.onerror?.();
    source.onerror?.();
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(statuses[statuses.length - 1]).toBe('auth-required');
    expect(source.readyState).toBe(MockEventSource.CLOSED);
    client.close();
  });

  it('ignores a delayed auth probe from a replaced native connection', async () => {
    let resolveOldProbe!: (response: Response) => void;
    const fetchMock = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveOldProbe = resolve; }))
      .mockResolvedValueOnce(new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const statuses: EventsClientStatus[] = [];
    const client = createEventsClient('http://localhost:3000/api/v1', {
      onStatusChange: (status) => statuses.push(status),
    });
    client.subscribe(vi.fn());
    const first = MockEventSource.instances[0];
    first.readyState = MockEventSource.CLOSED;
    first.onerror?.();
    await vi.advanceTimersByTimeAsync(2000);
    const second = MockEventSource.instances[1];
    second.readyState = MockEventSource.OPEN;
    second.onopen?.();
    resolveOldProbe(new Response('', { status: 401 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(second.readyState).toBe(MockEventSource.OPEN);
    expect(statuses[statuses.length - 1]).toBe('connected');
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    client.close();
  });

  it('classifies visible native EventSource 401 preflight as auth-required without reconnecting', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('', { status: 401, statusText: 'Unauthorized' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const statuses: EventsClientStatus[] = [];
    const client = createEventsClient('http://localhost:3000/api/v1', {
      onStatusChange: (status) => statuses.push(status),
    });

    client.subscribe(vi.fn());

    await vi.waitFor(() => expect(statuses).toContain('auth-required'));
    await vi.advanceTimersByTimeAsync(10_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(MockEventSource.instances).toHaveLength(1);
    expect(statuses).not.toContain('reconnecting');
    client.close();
  });

});
