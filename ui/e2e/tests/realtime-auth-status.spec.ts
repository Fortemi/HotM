import { readFileSync } from 'node:fs';
import { expect, test, type Page, type Route } from '@playwright/test';

const releasePolicy = JSON.parse(readFileSync(
  new URL('../../../agent-proxy/src/auth/fixtures/fortemi-auth-release-policy-v1.json', import.meta.url),
  'utf8',
));
const producerFixtures = JSON.parse(readFileSync(
  new URL('../../src/api/contracts/fortemi-producer-event-fixtures.json', import.meta.url),
  'utf8',
));
const authFixture = JSON.parse(readFileSync(
  new URL('../../src/api/contracts/system-compatibility-auth.json', import.meta.url), 'utf8',
));

// Keep unrelated API calls isolated when these checks target a published UI.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/**', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: '{}',
  }));
});

const compatibilityBase = {
  schema_version: 1,
  contract_revision: '2026-07-06',
  api: {
    name: 'fortemi',
    version: '2026.7.1',
    minimum_hotm_enterprise_client: '2026.7.1',
    git_sha_present: true,
    build_date_present: true,
  },
  deployment: {
    mode: 'local',
    edition: 'community',
    hosted_multi_tenant_ready: false,
  },
  capabilities: {},
  links: {
    openapi: '/api/v1/operator/openapi.yaml',
    asyncapi: '/api/v1/operator/asyncapi.yaml',
    health: '/health',
    streaming_health: '/api/v1/health/stream',
  },
};

async function installHealthyRoutes(page: Page, auth: Record<string, unknown>) {
  const healthy = async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'healthy', db: true, ollama: true, vector: true }),
    });
  };

  await page.route('**/api/v1/system/compatibility', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...compatibilityBase,
        auth: {
          ...auth,
          ...(auth.mode === 'hosted_oauth' ? {
            claim_contract_version: '1.1.0',
            claim_contract_profile: 'rust-node-jwt-v1',
            authority_release: releasePolicy.current_release.tag,
          } : {}),
        },
      }),
    });
  });
  await page.route(
    (url) => (url.pathname === '/healthz' || url.pathname === '/health' || url.pathname.startsWith('/health/')),
    healthy,
  );
  await page.route('**/api/v1/health', healthy);
  await page.route('**/api/v1/archives**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.route('**/api/v1/tags**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tags: [] }) });
  });
}

async function openSidebar(page: Page) {
  const sidebarHeading = page.getByText('Hall of the Mind', { exact: true });
  const sidebarToggle = page.getByRole('button', { name: 'Toggle Sidebar', exact: true }).first();
  // DOMContentLoaded may precede React rendering. Wait for the desktop heading
  // or mobile control before deciding whether the sidebar needs opening.
  await expect.poll(async () =>
    await sidebarHeading.isVisible() || await sidebarToggle.isVisible(),
  ).toBe(true);
  if (await sidebarHeading.isVisible()) return;
  await sidebarToggle.click();
  await expect(sidebarHeading).toBeVisible();
}

test.describe('Realtime auth and reachability status', () => {
  for (const scenario of [
    { name: 'public', schema: 'public', hosted: false, legacy: false, anonymous: false },
    { name: 'research', schema: 'archive_research', hosted: false, legacy: false, anonymous: false },
    { name: 'public', schema: 'public', hosted: false, legacy: true, anonymous: false },
    { name: 'research', schema: 'archive_research', hosted: false, legacy: true, anonymous: false },
    { name: 'research', schema: 'archive_research', hosted: false, legacy: true, anonymous: true },
    { name: 'research', schema: 'archive_research', hosted: true, legacy: false, anonymous: false },
  ]) {
    test(`filters and replays ${scenario.hosted ? 'hosted' : scenario.anonymous ? 'anonymous' : 'tenantless'} ${scenario.name} events (legacy=${scenario.legacy})`, async ({ page }) => {
      const tenant = '11111111-1111-4111-8111-111111111111';
      const token = scenario.hosted
        ? `header.${Buffer.from(JSON.stringify({ 'fortemi:tenant_id': tenant })).toString('base64url')}.signature`
        : scenario.anonymous ? null : 'synthetic-personal-session';
      await page.addInitScript(({ token, name }) => {
        if (token) localStorage.setItem('hotm_api_bearer_token', token);
        if (name !== 'public') localStorage.setItem('hotm_active_memory', name);
      }, { token, name: scenario.name });
      await installHealthyRoutes(page, {
        required: !scenario.anonymous, mode: scenario.hosted ? 'hosted_oauth' : scenario.anonymous ? 'anonymous_local' : 'oauth',
        oauth_issuer_configured: !scenario.anonymous, tenant_context_available: scenario.hosted,
      });
      await page.route('**/api/v1/memory/context*', route => route.fulfill({
        contentType: 'application/json', body: JSON.stringify({ name: scenario.name, schema_name: scenario.schema }),
      }));
      await page.route('**/api/v1/notes?*', route => route.fulfill({
        contentType: 'application/json', body: JSON.stringify({ notes: [], total: 0 }),
      }));
      const requests: Route[] = [];
      await page.route('**/api/v1/events**', route => { requests.push(route); });
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /open realtime activity/i }).click();
      await expect(page.getByText('Recent Activity', { exact: true })).toBeVisible();
      await expect.poll(() => requests.length).toBe(1);
      const envelope = (eventType: string) => {
        const value = structuredClone(producerFixtures.cases.find((entry: { eventType: string }) => entry.eventType === eventType).envelope);
        value.memory = scenario.name;
        if (scenario.hosted) value.tenant_id = tenant;
        else delete value.tenant_id;
        if (!scenario.legacy) Object.assign(value, { archive_name: scenario.name, archive_schema: scenario.schema });
        return value;
      };
      const frame = (value: Record<string, unknown>) =>
        `id: ${value.event_id}\nevent: ${value.event_type}\ndata: ${JSON.stringify(value)}\n\n`;
      const accepted = envelope('note.created');
      const rejected = { ...accepted, event_id: 'foreign-event',
        ...(scenario.hosted ? { tenant_id: '22222222-2222-4222-8222-222222222222' }
          : { archive_schema: 'archive_other' }) };
      const tenantlessHosted = { ...accepted, event_id: 'missing-tenant', tenant_id: undefined };
      await requests[0].fulfill({ contentType: 'text/event-stream',
        body: frame(accepted) + frame(rejected) + (scenario.hosted ? frame(tenantlessHosted) : '') });
      await expect(page.getByText('NoteCreated received.', { exact: true })).toBeVisible();
      await expect(page.getByText('buffer: 1/200', { exact: true })).toBeVisible();
      await expect.poll(() => requests.length).toBe(2);
      const headers = requests[1].request().headers();
      if (token) expect(headers.authorization).toBe(`Bearer ${token}`);
      else expect(headers.authorization).toBeUndefined();
      expect(headers['x-fortemi-memory']).toBe(scenario.name);
      expect(headers['last-event-id']).toBe(accepted.event_id);
      const replayed = envelope('note.updated');
      if (scenario.legacy) replayed.memory = scenario.schema;
      await requests[1].fulfill({ contentType: 'text/event-stream', body: frame(replayed) });
      await expect(page.getByText('NoteUpdated received.', { exact: true })).toBeVisible();
      await expect(page.getByText('buffer: 2/200', { exact: true })).toBeVisible();
    });
  }

  test('rejects hosted/false/no-tenant compatibility before SSE admission', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hotm_api_bearer_token', 'unbound-hosted-session'));
    await installHealthyRoutes(page, {
      ...authFixture.modes.hosted_oauth, tenant_context_available: false,
    });
    let sseRequests = 0;
    await page.route('**/api/v1/events**', route => {
      sseRequests++;
      return route.fulfill({ contentType: 'text/event-stream', body:
        'id: tenantless\nevent: note.created\ndata: {"event_type":"note.created","memory":"public","payload":{"type":"NoteCreated"}}\n\n',
      });
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /open realtime activity/i }).click();
    await expect(page.getByText('state: incompatible', { exact: true })).toBeVisible();
    await expect(page.getByText('buffer: 0/200', { exact: true })).toBeVisible();
    expect(sseRequests).toBe(0);
  });

  for (const credential of ['OIDC', 'PAT']) {
    test(`rejects external ${credential} attributed delivery/replay with a clear tenant status`, async ({ page }) => {
      const token = credential === 'PAT' ? 'fortemi_pat_opaque'
        : `header.${Buffer.from(JSON.stringify({ iss: 'https://idp.example.com', sub: 'user' })).toString('base64url')}.signature`;
      await page.addInitScript(token => localStorage.setItem('hotm_api_bearer_token', token), token);
      await installHealthyRoutes(page, authFixture.modes.external_oidc);
      await page.route('**/api/v1/notes?*', route => route.fulfill({
        contentType: 'application/json', body: JSON.stringify({ notes: [], total: 0 }),
      }));
      const requests: Record<string, string>[] = [];
      await page.route('**/api/v1/events**', route => {
        requests.push(route.request().headers());
        const value = structuredClone(producerFixtures.cases.find((c: { eventType: string }) => c.eventType === 'note.created').envelope);
        Object.assign(value, { tenant_id: '11111111-1111-4111-8111-111111111111', archive_schema: 'public' });
        return route.fulfill({ contentType: 'text/event-stream', body:
          `id: ${value.event_id}\nevent: note.created\ndata: ${JSON.stringify(value)}\n\n`,
        });
      });
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /open realtime activity/i }).click();
      await expect(page.getByText('state: tenant-context-unavailable', { exact: true })).toBeVisible();
      await expect(page.getByText('Realtime is unavailable because Fortemi does not expose this session’s verified tenant context.', { exact: true })).toBeVisible();
      await expect(page.getByText('buffer: 0/200', { exact: true })).toBeVisible();
      await expect(page.getByText('replay cursor: n/a', { exact: true })).toBeVisible();
      await page.waitForTimeout(1200);
      expect(requests).toHaveLength(0);
    });
  }

  test('shows auth-required when Fortemi is reachable but notes and SSE return 401', async ({ page }) => {
    await installHealthyRoutes(page, {
      required: true,
      mode: 'hosted_oauth',
      oauth_issuer_configured: true,
      tenant_context_available: true,
    });
    await page.route('**/api/v1/notes?*', async (route) => {
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Unauthorized' }) });
    });
    let sseResponses = 0;
    await page.route('**/api/v1/events**', async (route) => {
      sseResponses++;
      await route.fulfill({ status: 401, contentType: 'text/plain', body: 'Unauthorized' });
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await openSidebar(page);

    await expect(page.getByText('Auth Required')).toBeVisible();
    await expect.poll(() => sseResponses).toBeGreaterThan(0);
    await expect(page.getByText('Offline Mode')).not.toBeVisible();
    await expect(page.getByText(/Fortemi is reachable, but this session is not authorized for notes or realtime events/i)).toBeVisible();
  });

  test('shows auth-required when Fortemi is reachable but notes and SSE return 403', async ({ page }) => {
    await installHealthyRoutes(page, {
      required: true,
      mode: 'hosted_oauth',
      oauth_issuer_configured: true,
      tenant_context_available: true,
    });
    await page.route('**/api/v1/notes?*', async (route) => {
      await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Forbidden' }) });
    });
    let sseResponses = 0;
    await page.route('**/api/v1/events**', async (route) => {
      sseResponses++;
      await route.fulfill({ status: 403, contentType: 'text/plain', body: 'Forbidden' });
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await openSidebar(page);

    await expect(page.getByText('Auth Required')).toBeVisible();
    await expect.poll(() => sseResponses).toBeGreaterThan(0);
    await expect(page.getByText('Offline Mode')).not.toBeVisible();
    await expect(page.getByText(/Fortemi is reachable, but this session is not authorized for notes or realtime events/i)).toBeVisible();
  });

  test('treats opaque legacy WebSocket HTTP 410 handshake failure as transport failure', async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __HOTM_WS_ATTEMPTS__?: number }).__HOTM_WS_ATTEMPTS__ = 0;
      class MockWebSocket extends EventTarget {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState = MockWebSocket.CONNECTING;
        onopen: ((event: Event) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;

        constructor(public readonly url: string) {
          super();
          (window as unknown as { __HOTM_WS_ATTEMPTS__: number }).__HOTM_WS_ATTEMPTS__ += 1;
          setTimeout(() => {
            this.readyState = MockWebSocket.CLOSED;
            const close = new CloseEvent('close', { code: 1006, reason: '' });
            this.onclose?.(close);
            this.dispatchEvent(close);
          }, 0);
        }

        send() {}
        close() {
          this.readyState = MockWebSocket.CLOSED;
        }
      }
      window.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    });
    await installHealthyRoutes(page, {
      required: false,
      mode: 'anonymous_local',
      oauth_issuer_configured: false,
      tenant_context_available: false,
    });
    await page.route('**/api/v1/notes?*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ notes: [], total: 0 }) });
    });
    await page.route('**/api/v1/events**', () => new Promise(() => {}));

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await openSidebar(page);

    await expect(page.getByText('Offline Mode')).not.toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __HOTM_WS_ATTEMPTS__?: number }).__HOTM_WS_ATTEMPTS__ ?? 0)).toBeGreaterThan(0);
    await page.waitForTimeout(3200);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __HOTM_WS_ATTEMPTS__?: number }).__HOTM_WS_ATTEMPTS__ ?? 0)).toBeGreaterThan(1);
    await expect(page.getByRole('button', { name: /open realtime activity/i }).getByText('incompatible')).not.toBeVisible();
  });

  test('keeps Offline Mode reserved for health-check unreachability', async ({ page }) => {
    await page.route('**/api/v1/system/compatibility', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...compatibilityBase,
          auth: {
            required: false,
            mode: 'anonymous_local',
            oauth_issuer_configured: false,
            tenant_context_available: false,
          },
        }),
      });
    });
    await page.route(
      (url) => (url.pathname === '/healthz' || url.pathname === '/health' || url.pathname.startsWith('/health/')),
      async (route) => route.abort('failed'),
    );
    await page.route('**/api/v1/health', async (route) => route.abort('failed'));
    await page.route('**/api/v1/notes?*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ notes: [], total: 0 }) });
    });
    await page.route('**/api/v1/events**', () => new Promise(() => {}));

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await openSidebar(page);

    await expect(page.getByText('Offline Mode')).toBeVisible();
    await expect(page.getByText('Auth Required')).not.toBeVisible();
  });
});

test('reports observable SSE 410 as incompatible while health remains reachable', async ({ page }) => {
  let eventResponses = 0;
  page.on('response', (response) => {
    if (response.url().includes('/events') && response.status() === 410) eventResponses++;
  });
  await installHealthyRoutes(page, {
    required: true, mode: 'hosted_oauth', oauth_issuer_configured: true, tenant_context_available: true,
  });
  await page.route('**/api/v1/notes?*', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ notes: [], total: 0 }),
  }));
  await page.route('**/api/v1/events**', (route) => route.fulfill({
    status: 410, contentType: 'text/plain', body: 'Gone',
  }));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect.poll(() => eventResponses).toBeGreaterThan(0);
  // The compact header badge is intentionally hidden on mobile; the activity
  // drawer exposes the connection state at every supported viewport.
  await page.getByRole('button', { name: /open realtime activity/i }).click();
  await expect(page.getByText('state: incompatible', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await openSidebar(page);
  await expect(page.getByText('Offline Mode')).not.toBeVisible();
  await expect(page.getByText('Auth Required')).not.toBeVisible();
});
