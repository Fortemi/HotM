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
- Tenantless legacy streams admitted only for `anonymous_local`/single-tenant
  `oauth` with explicit `tenant_context_available: false`; default `public` and
  named archives, including legacy request names that differ from their schemas
- Hosted false/missing tenant capability rejection; strict hosted schema and
  tenant checks on live delivery and replay
- External OIDC/PAT attributed delivery/replay rejected before opening SSE with
  a persistent `tenant-context-unavailable` status and explanation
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

The same browser spec covers default and named tenantless archive events, legacy
envelopes, hosted tenant mismatch/missing-tenant rejection, and replay requests
with `Last-Event-ID`. Run both workflow viewports with:

```bash
cd ui
npx playwright test --config scripts/playwright-mocked-ci.config.cjs realtime-auth-status.spec.ts
```

The producer fixture receipt is independently pinned to Fortemi
`b3ed9ee42e756093eccac7d03fcc99b3eeb6d2cd`, including its AsyncAPI bytes. Its 48
example payloads remain legacy-compatible; the archive regressions add envelope
attribution at mocked stream boundaries. Older tenantless envelopes from
explicitly admitted single-tenant legacy sessions match `memory` against either
the server-resolved name or schema. A supplied `archive_schema` always requires
canonical matching, as does hosted legacy `memory`. Names never imply schemas.
These checks cover consumer behavior with mocked network boundaries.

External OIDC/PAT realtime remains unavailable because the inspected server
identity contract omits the verified tenant. The activity drawer explains this
status without reporting a connected stream or silently discarding events.
Fortemi must add a versioned, pinned `/api/v1/me` response field `tenant_id`
(non-null verified tenant UUID, equal to SSE attribution for OIDC and PATs)
before HotM can bind and admit these streams. See the round-2 source pins and
field inventory in the SAD addendum; this does not add sign-in behavior.
