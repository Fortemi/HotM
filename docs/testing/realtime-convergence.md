# Realtime Convergence Test Suite

This suite verifies that HotM converges correctly when realtime events are initiated by another client, process, or agent.

## Run Locally

```bash
cd ui
npm run test:realtime
```

## Covered Areas

- Event normalization and routing buckets
- Duplicate suppression (`event_id`) and burst coalescing
- HallOfMind non-initiator convergence (`NoteCreated`, `NoteUpdated`, `NoteDeleted`)
- Attachments panel reactive refresh behavior
- SSE replay cursor reconnect path (`Last-Event-ID` header)
- Canonical `archive_schema` matching with legacy `memory` fallback; envelope
  `archive_name` and `archive_schema` preserved in normalized events
- Verified tenant binding through `/api/v1/me` for authenticated modes with
  `tenant_context_available: false`; default `public` and named archives,
  including legacy envelopes matched against canonical schemas
- Hosted false/missing tenant capability rejection; strict hosted schema and
  tenant checks on live delivery and replay
- External OIDC/PAT live/replayed envelopes admitted only for the exact `/me`
  tenant; lookup failures and missing/malformed IDs leave a persistent
  `tenant-context-unavailable` status and drop attributed events
- Rebinding before reconnect and after credential/identity changes; stale
  lookups discarded, cursors cleared when the tenant or sign-in identity changes
- Auth-required classification for reachable Fortemi sessions whose notes or
  SSE requests return `401` or `403`
- Native EventSource visible-status probing so same-origin `401`/`403`/`410`
  handshakes become terminal auth/incompatibility states instead of retry churn
- Reauthentication recovery with a new bearer token and tenant-bound fetch SSE
  subscription
- Legacy WebSocket admission policy for anonymous-local, unscoped sessions only;
  opaque browser WebSocket handshake failures remain transport failures unless a
  close reason/status is actually visible

## Status Guidance

`Offline Mode` is reserved for health-check or transport reachability failure.
When health is reachable but notes or realtime events are unauthorized, HotM
must show `Auth Required` and keep note mutations disabled until the session has
valid Fortemi authorization. Fetch-based SSE can classify `401`/`403` and `410`
directly. Native EventSource cannot expose HTTP status through `onerror`, so
HotM performs a same-origin fetch status probe and cancels native reconnects
when that probe reveals an auth or incompatibility terminal state.

The legacy `/api/v1/ws` path is allowed only for the advertised anonymous-local,
unscoped profile. Browser WebSocket upgrade failures usually surface as opaque
`1006` closes without the HTTP status; those are treated as transport failures
and may retry. Only an actually visible `410` status/reason is classified as
legacy incompatibility.

## CI

The realtime suite is executed in the `quality-gate` job (`.gitea/workflows/ui-ci.yml`) as a dedicated step.

## Flaky Timing Troubleshooting

- Use fake timers (`vi.useFakeTimers`) for reconnection/coalescing logic.
- Keep bounded windows deterministic (`advanceTimersByTime` with explicit durations).
- Prefer fixture-driven event arrays over open-ended async streams.
- Avoid assertions that depend on wall-clock ordering; assert on normalized event identity and final state.

### Additional subscribers after terminal status

Opening the Realtime Activity drawer subscribes another view to the shared
transport. It must preserve an existing `auth-required`, `incompatible`, or
`tenant-context-unavailable` state,
without a fresh compatibility request or replacing the status with `connecting`.
An explicit close/reset still permits a new transport with updated credentials.

The realtime auth browser fixture supplies the accepted hosted claim-authority
tuple and confirms that SSE requests actually occur. It covers 401, 403,
observable SSE 410, opaque legacy WebSocket failure, and unreachable health
(including `/healthz`). The 410 assertion uses the activity drawer on desktop and
mobile because the compact header badge is hidden on narrow viewports.

The same browser spec covers default and named tenant-bound archive events,
legacy envelopes, external OIDC/PAT and hosted tenant mismatch/missing-tenant
rejection, `/me` failure, and replay requests
with `Last-Event-ID`. Run both workflow viewports with:

```bash
cd ui
npx playwright test --config scripts/playwright-mocked-ci.config.cjs realtime-auth-status.spec.ts
```

The producer fixture receipt is independently pinned to Fortemi
`b3ed9ee42e756093eccac7d03fcc99b3eeb6d2cd`, including its AsyncAPI bytes. Its 48
example payloads remain legacy-compatible; the archive regressions add envelope
attribution at mocked stream boundaries. The shared realtime service now requires
the exact verified tenant from `/me` for authenticated modes when compatibility
tenant context is false, including authenticated community mode. Anonymous local
sessions keep tenantless single-tenant admission without `/me` binding. A supplied
`archive_schema` requires canonical matching, as does legacy `memory` on these
bound streams. Names never imply schemas. These checks cover consumer behavior
with mocked network boundaries.

Verified tenant binding (HotM #322 / Fortemi #1207): external OIDC/PAT and
authenticated sessions with `tenant_context_available: false` bind through
`GET /api/v1/me` before SSE. The `anonymous_local`, `required: false` profile
keeps the tenantless single-tenant admission from `6c2c8c9` and never uses `/me`
for binding. `/me` requires an authenticated principal and returns 401 for
anonymous requests; in a binding-required mode that rejection fails closed.
The producer-owned operation and `MeResponse` schema are pinned in
`ui/src/api/contracts/fortemi-me-tenant-contract.json` to Fortemi
`2b854266ebec21ff3fe04b56cf519f0f248cbe07`, OpenAPI SHA-256
`d69844e73917d23d8337dc166147ae7d80ef9492e5d442c755154642e1dcd462`.
Its required UUID `tenant_id` is the principal's verified tenant, byte-identical
to live/replayed SSE attribution: configured external-OIDC tenant, hosted tenant,
or the reserved nil tenant (`00000000-0000-0000-0000-000000000000`) for an
authenticated community principal. This additive operation pin leaves the
independent OpenAPI, AsyncAPI, compatibility, shard and auth-profile receipts unchanged.

Bind only a well-formed, unmodified tenant UUID from `/me`; token hints, manual
tenant selection and the first event cannot establish this binding. Application
envelopes must have exactly that top-level `tenant_id` and the server-resolved
archive schema on both live delivery and replay. Validate tenant attribution
before legacy normalization: missing/null/foreign top-level tenants never
dispatch or advance the cursor, even with matching `metadata.tenant_id`.
A `/me` error or absent/malformed tenant leaves `tenant-context-unavailable`, no stream and no attributed delivery. The activity
inspector explains that verified tenant context could not be loaded and suggests
signing in again or reconnecting.

Every connection attempt requires a completed binding, including later
`EventsClient.subscribe()` calls and reconnects. Concurrent subscribers share a
pending lookup; pending, failed or null bindings reject all events and cannot
advance cursors. Fetch `/me` again before each later attempt; retain
`Last-Event-ID` only while the verified tenant is unchanged. Token, endpoint,
archive and identity changes fence out pending lookups/events, replace the stream and clear its cursor; no binding
is cached across sign-in identities. The `tenant_context_available: true` path
keeps its existing compatibility admission and skips `/me` binding. Compatibility still rejects hosted false/missing
capabilities or contradictory hosted deployment metadata before `/me` admission.
Local-only workflows remain available; this change adds no sign-in flow.

Round-3 regression corrections (audit pass 2): after successful hosted or `/me`
binding, `resync_required` and `events.lagged` may omit tenant/archive attribution
as emitted by Fortemi `2b854266`. Conflicting tenant or archive scope still
rejects the control and its cursor; pending or failed binding rejects controls
and application events alike. Canonical top-level tenant checks for application
data remain strict. Tests exercise actual `EventsClient` dispatch on live/replay
and the shared service's recovery callbacks for both session kinds.

Anonymous local admission with `required: false` never calls `/me`, including
with an optional stored bearer and no tenant hint. A bearer or explicit archive
selection resolves the server archive and filters live/replay events and cursors
by that archive, restoring `6c2c8c9`. Credential-free default selection retains
the baseline unscoped stream; named anonymous selections remain archive-filtered.
Tests cover optional-bearer default `public` and configured default archives,
canonical and legacy attribution, and foreign-archive rejection without cursor
advancement on live delivery and replay.

`websocket-archive-context.test.ts` covers bind success (OIDC/PAT and conflicting
JWT hints), lookup failures, missing/malformed IDs, missing/foreign envelopes,
replay, reconnect revalidation/failure, tenant changes, identity changes and
late responses. `events.test.ts` covers subscriptions during pending binding,
after failed rebinding, and missing/null canonical tenants with misleading legacy
metadata on live/replay. `realtime-auth-status.spec.ts` uses authenticated
principals for binding success, the reserved nil community tenant, anonymous
`/me` 401 in binding-required modes, and anonymous tenantless live/replay without
`/me` binding on desktop/mobile. These are mocked consumer checks and pinned source evidence, not live authorization,
hosted tenant-isolation or portable-data qualification.

### Behavioral comparison against `6c2c8c9` (round 3)

An isolated mocked comparison executes both the baseline service/EventsClient
extracted with `git show` and the current pair, using the same session inputs
and SSE frames. Its observations and source/test hashes are recorded in
`.aiwg/reports/hotm-322-verified-tenant.json`.

| Session | Baseline behavior retained | Remaining intentional difference |
| --- | --- | --- |
| Hosted, tenant context available | No `/me`; archive/tenant filtering; unscoped recovery controls delivered; conflicting controls rejected. | Application envelopes missing/null top-level tenant are rejected even when legacy metadata matches (round-2 fix). |
| Anonymous local without bearer | No `/me`; default selection remains unscoped; explicit selections resolve/filter archives. | None for tenantless sessions. |
| Anonymous local with optional bearer, no tenant hint | No `/me`; default archive resolves; matching legacy/canonical events replay; foreign archives never advance cursors. | None. |
| External OIDC JWT | Unknown/malformed or unavailable binding fails closed. | Previously always unavailable; now `/me` binds the verified tenant and archive before SSE, revalidates on reconnect, and fences identity changes. |
| External PAT | Same failure posture as external OIDC JWT. | Same new `/me` admission/revalidation as external OIDC JWT. |
| Community OAuth PAT | Server-resolved archive filtering and recovery controls. | `/me` now binds the reserved nil tenant; tenant-attributed events replace baseline tenantless admission. Lookup failure stops SSE. |

Across verified bindings, pending/failed lookups block delivery and cursor
advancement; tenant changes clear replay state. The stricter canonical
attribution rule applies to any bound session. These differences preserve the
round-2 fixes. The comparison is mocked consumer evidence and does not qualify
live authorization or hosted tenant isolation.
