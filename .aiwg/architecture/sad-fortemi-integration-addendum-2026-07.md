---
title: SAD Addendum - Fortemi v2026.7.1 Integration Architecture
status: proposed
date: 2026-07-14
artifact_type: software-architecture-document-addendum
related_artifacts:
  - .aiwg/architecture/software-architecture-doc.md
  - .aiwg/architecture/adr/ADR-010-fortemi-v2026-07-api-coverage.md
  - .aiwg/architecture/adr/ADR-011-fortemi-media-call-surface-disposition.md
  - .aiwg/api/compatibility/fortemi-v2026-07-route-coverage.md
  - .aiwg/requirements/fortemi-api-integration-requirements-2026-07.md
  - .aiwg/design/fortemi-v2026-07-capability-surface-matrix.md
  - .aiwg/design/fortemi-v2026-07-ux-integration-addendum.md
  - .aiwg/planning/fortemi-v2026-07-implementation-roadmap.md
  - .aiwg/testing/api-contract-test-plan-addendum-2026-07.md
  - .aiwg/reports/fortemi-hotm-integration-audit-2026-08-15.md
---

# SAD Addendum - Fortemi v2026.7.1 Integration Architecture

## Current Delivery Checkpoint: Cycle99

The Cycle98 mobile note-control correction supersedes the clipping limitation
in earlier entries. Cycle99 repeats all 2178 UI tests, typecheck and build on
the same runtime source. Read-authorized memory/context resolution remains a
producer dependency; no client-derived fallback or capability promotion is
introduced. Source delivery, exact-head CI, immutable consumer pins and release
acceptance are tracked separately. Real-device evaluation and suite NO-GO remain.

## Cycle97 Context-Owned Job Cache: Phase2

The job cache now uses a strict, bounded v2 envelope and an opaque owner derived
from endpoint, effective session/tenant hint, selection, and server-resolved
archive name/schema. Current read-authorized context resolution must succeed
before hydration. Foreign, malformed, oversized and legacy unknown-owner data
is never hydrated; existing bytes are preserved. The owner is a cache
discriminator, not authentication or encryption. Live updates during admission
win over the saved snapshot; stale admission/digest completions cannot hydrate.
Effective API endpoint changes also invalidate requests, views and streams.
Buffered event coalescers and dedup state reset on context changes; reentrant
listeners cannot receive an in-flight event from the previous context.

Final500focused/2177full UI tests, typecheck and build pass with zero unhandled
errors. The production browser against the actual owned hosted daemon passes
17controls, including three real model-free worker jobs, matching visible job
content, same-context reload while the real jobs endpoint returns503, separate
tenant/archive cache owners, foreign-context/logout clearing, and unchanged
legacy/local-only bytes. Automatic reconnect sends a cursor from a nonempty
live stream. This is not proof of a nonempty replay response.

The producer runtime, OpenAPI and installed Core package are unchanged. The
harness adds only three predefined job controls with bounded file handshakes.
Core220groups/293requests and655durable audit rows pass. Ten serial Phase2 jobs
are terminal:4PASS,5failures and1intentional stop; failed receipts are retained.
The runner now rejects duplicate cache/deadline options instead of silently
replacing an earlier value. Eight runner tests pass; containment is unchanged.

This is a source-bound candidate, not delivered compatibility or full session
isolation. Default/archive administration without a client context change,
other persisted stores, nonempty replay, native and full lifecycle/every-consumer
acceptance remain. The390px selected-note toolbar still clips and compresses its
title; mobile usability is NOT_PASS. No authority/profile/pin promotion or
destructive data migration. Source rollback is possible, but old code would
restore its old unscoped-cache behavior; preserved legacy data is not safe to
rehydrate merely because rollback was chosen. Full CI/delivery/release sweep,
publication holds and suite NO-GO remain. Evidence: suite Cycle97
phase2-summary.json and browser-third/browser-receipt.json.

## Cycle97 Live Job Store Lifetime: First Stage

The central job store now resets live job/queue/step/pause/staleness state on
effective session, tenant-hint or archive changes, including cross-tab storage
and logout. Subscriptions are replaced with revision-bound callbacks so old
callbacks cannot repopulate the reset view. Pause refreshes reject obsolete
context and out-of-order same-context completions. Idempotent disposal removes
only this store's subscriptions and timer; shared transport is not stopped.
HMR and test teardown call disposal. Connection/staleness-only notifications
no longer rewrite the saved job data.

The 11 regression failures reproduced before the fix. Final focused30 and
broader426 tests, full2145 UI tests, typecheck and production build pass with
zero unhandled errors, inside three serial bounded jobs. No browser/daemon
acceptance was rerun for this stage. Source rollback is available.

This is not complete job-store or application isolation: legacy unscoped
hotm.jobStore hydration still exists, and persistence needs explicit ownership,
same-context reload preservation and rejection of foreign/unknown ownership.
Buffered event delivery to newly registered listeners also needs adversarial
coverage. Do not infer those properties from tests of old callback closures.
Mobile clipping, nonempty browser replay and the full lane/CI/delivery/release
gates remain. No wire/schema/pin promotion; suite NO-GO is unchanged.

## Cycle96 Data-Context Ownership

The context-owned React subtree now remounts on effective session/selection changes.
In-flight HTTP work has owned abort/generation fencing through admission, retry and
decode; compatibility state has an independent reset/completion generation guard.
Credentials remain private in memory, not React keys or notification payloads.
Context switches intentionally discard in-memory drafts, selection and media; no
persistent personal data is deleted. Requests already dispatched may still commit.

Eleven real browser controls now qualify correct note IDs and clearing across
archive/tenant/logout, not just stream replacement. External job persistence and
other stores remain independent; the selected-note mobile toolbar clips controls.
See ADR-010 Cycle96 and suite receipts. No full mobile/native/session-isolation,
immutable authority, full-lifecycle or release claim; suite NO-GO retained.

## Cycle95 Application State Boundary

Owned auth/memory notifications now replace realtime streams across same-tab setters
and cross-tab storage changes. The existing generation/cursor guards remain.
Actual production browser bytes pass six stream lifecycle controls with the real
hosted daemon. This advances browser transport evidence, not full session isolation.

The central job store remains unscoped across hydration and context changes, with
an unfenced async pause refresh. The note navigator visibly retains tenant A data
after a tenant B switch; the browser records no new notes request. Application
state, caches and pending work must invalidate together before broader qualification.
See ADR-010 Cycle95 and suite Cycle95 receipts; no changed wire schema or delivered
authority pin, native/full-lifecycle claim or release readiness.

## 1. Purpose

Cycle94 candidate adopts the producer selected-memory endpoint through the real
HTTP client, with4096byte bounded JSON/exact-field decoding. Admission no longer
uses admin archive inventory or infers a default. The resolved name/schema tuple
retains generation fencing and independent stream authorization. Source-bound
generated-schema/client and actual-server receipts are separate from UI tests;
immutable authority pins, full lifecycle/browser/native/CI/releases remain open.
See ADR-010 Cycle94 and the suite acceptance summary for exact outcomes.

Cycle93 producer candidate separates selected-memory read metadata at
`GET /api/v1/memory/context` from admin archive inventory. Only the authorized
name/schema snapshot is returned. HotM adoption and producer-authority pins are
pending; Cycle92's hosted NOT_PASS is not superseded by a producer-only test.
See ADR-010 Cycle93 and the producer selected-memory-context impact record.

Cycle92 clarification: hosted realtime flows from the current browser selection
through the real archive API resolver into separate request-name/event-schema
fields. The realtime service fences the resolved tuple by session, selection and
connection generation; changed selection closes old streams before reconnecting.
Pending coalesced events and rendered queue counters are cleared. No mapping is
persisted as authorization, and the server still verifies tenant/archive access.
See ADR-010 Cycle92 and the suite checkpoint. Wire authorities, sidecar pins and
named-profile claims do not change. Full hosted lifecycle/release gates remain.

This flow is a locally tested candidate, not a hosted-ready path. Cycle92's
actual-server lookup returns503 before SSE admission because archive GET handlers
are not tenant-transaction migrated. Listing additionally has an admin-only
policy, so default resolution for ordinary readers needs an authoritative
producer solution. Keep both guards and the hosted NOT_PASS result.

This addendum updates the HotM Software Architecture Document for the Fortemi server API and capability surface. The 2026-08-15 audit evaluates HotM `bf00c6c5334707621e8c6fd96bfcff908ee1f770` against the Fortemi checkout and route inventory at `48bc0a0b`; the consumed OpenAPI and AsyncAPI artifacts remain pinned to producer `5ea08229c9f1565122df5f8e6906e89d98dc7e75`.

The original SAD remains the baseline for the local-first HotM architecture. This addendum defines the target integration architecture across API clients, UX surfaces, realtime streams, admin controls, agent tools, compatibility guards, and route coverage verification. It does not assert that the target is implemented merely because a matching route or client method exists.

### 1.1 Current-State Qualification

The generated 202-route inventory proves route discovery and client/surface disposition only. It does not, by itself, prove:

- OpenAPI request/response schema compatibility.
- AsyncAPI event-envelope or event-payload compatibility.
- Knowledge Shard import/export losslessness.
- compatibility-revision or minimum-client negotiation.
- cross-language JWT claim behavior.

Those properties remain target-state gates until the executable controls in the API contract test addendum pass against a pinned Fortemi producer.

### 1.2 2026-08-15 Audit Status

The architecture is not yet verified as a complete server umbrella. The
following independent gates are open:

| Boundary | Architectural gap | Issue |
| --- | --- | --- |
| Compatibility | The parser is display-oriented; startup and remote mutations are not admitted through a pinned, API-version-aware fail-closed decision. | #286 |
| Realtime context | SSE and WebSocket do not preserve the REST bearer, memory, and tenant context or independently reject cross-context events. | #285 |
| Event payloads | Event names and envelope identity are pinned, but every AsyncAPI payload is not validated on both transports. | #288 |
| Operation coverage | Route prefixes and source-file existence can classify an operation as covered without typed request/response, auth, UI, agent, or live proof. | #290 |
| Umbrella UX | Supported server capabilities still lack user/operator workflows or explicit exclusions. | #287 |
| Agent authority | Privilege metadata and Node auth fixtures are not installed as mandatory server-side tool-execution controls. | #123, #231 |
| Portable data | Revision-21 `full-v1` is pinned as a receipt-bound opt-in; `record-v1` remains unadvertised and unsupported. | #292 delivered |
| Browser verification | The mocked browser suite has 36 unexpected failures and is not currently a reliable release gate. | #291 |

The exact OpenAPI pin remains healthy at 193 paths and 251 operations, and the
exact AsyncAPI pin remains healthy at 48 event names. Those passing artifact
identity checks do not waive any open gate above.

## 2. Architectural Drivers

| Driver | Implication |
| --- | --- |
| Complete current-server capability awareness | HotM must maintain a route inventory and map each route family to UI, API client, agent tool, or documented exclusion. |
| Local-first continuity | Missing advanced server features must not break core note capture/search/archive workflows. |
| Capability-gated production controls | Unknown, preview, unavailable, or degraded server states must disable production-affecting actions. |
| Streaming-first server additions | HotM needs reusable POST-SSE/ReadableStream plumbing for chat stream and ingest stream. |
| Operator visibility | Admin/realtime views must show health, backpressure, connector, and compatibility state without developer tools. |
| Secret hygiene | UI, logs, fixtures, and agent tool output must not expose API keys, ingest tokens, webhook secrets, connector credentials, tenant secrets, raw private paths, or KMS identifiers. |

## 3. System Context Delta

### 3.1 Existing Context

HotM is a React/Tauri desktop and web UI consuming a Fortemi API base URL, with optional desktop adapter behavior and an agent-proxy for provider and tool execution. The main Fortemi integration points are:

- `ui/src/api/*` typed API modules.
- `ui/src/services/realtimeEventBus.ts` and `websocket.ts` for SSE/WS convergence.
- Admin panels for compatibility, inference, document types, webhooks, archives, backup, and jobs.
- `agent-proxy/src/tools.ts` for server-side Fortemi tool calls from the embedded assistant.

### 3.2 New Fortemi v2026.7.1 Integration Context

The route inventory extracts 202 server route declarations and classifies their HotM disposition:

| Status | Count | Architectural meaning |
| --- | ---: | --- |
| covered | 188 | Existing HotM architecture has a consuming module, surface, tool, or compatibility-bound route-disposition evidence. This is not schema or semantic conformance. |
| partial | 0 | No current verifier rows remain partial; future partial rows must be issue-backed before closure. |
| gap | 0 | No undisposed route family remains in the current verifier baseline; independent contract gates may still be open. |
| decision_needed | 0 | No current route requires a new product/UX disposition before implementation or exclusion. |
| documented_exclusion | 14 | Route family is outside current HotM UX claims and must remain explicitly excluded. |

## 4. Component Architecture Delta

### 4.1 API Client Layer

Add or extend typed modules for these route families:

| Route family | Target module | Notes |
| --- | --- | --- |
| `/api/v1/chat/stream` | `ui/src/api/chat.ts` or new stream helper | POST-SSE parser; fallback to sync chat. |
| `/api/v1/health/streaming` | `ui/src/api/health.ts` | Chat/ingest/connector counters and degraded states. |
| `/api/v1/ingest/stream`, `/api/v1/ingest/tokens` | new `ui/src/api/ingest.ts` | Token mint/revoke plus NDJSON stream client. |
| `/api/v1/webhooks/incoming*` | extend `ui/src/api/webhooks.ts` or new `incoming-webhooks.ts` | Keep outbound and incoming concepts distinct. |
| `/api/v1/inbound-sources*` | new `ui/src/api/inboundSources.ts` | Cost-gated connector lifecycle. |
| backup/database/memory/knowledge-archive routes | extend `ui/src/api/backup.ts` | Full current backup family and sidecar limitations. |
| vision/audio/calls | Proposed by ADR-011; owned by #259 | Vision/audio attachment actions are implemented; calls remain Admin/Realtime Debug diagnostics or exclusion; Twilio realtime initially excluded unless diagnostics require it. |

### 4.2 Stream Transport Layer

HotM should add a reusable POST stream reader with these responsibilities:

- Send request bodies for POST-based SSE endpoints.
- Parse SSE-style `event:` / `data:` frames and NDJSON-like payloads where applicable.
- Support abort/cancel through `AbortController`.
- Surface terminal `done` and `error` events.
- Preserve retry and resume metadata such as `Last-Event-ID` and `X-Ingest-Cursor` without inventing client-authoritative cursors.
- Normalize 401, 410, 429, and 503 into user-facing degraded states.

Consumers:

- Native Fortemi chat stream (#242).
- Inference stream if a shared parser is practical.
- NDJSON ingest stream (#255).

### 4.3 Admin / Operator UX Layer

Admin should remain the home for operator-facing server controls:

- API Surface / Compatibility: compatibility and route coverage summary.
- Streaming Health: chat tokens/drops/disconnects, ingest backpressure/rate limit, inbound connector lag/errors (#254).
- Incoming Webhook Receivers: HMAC/schema/idempotency receiver lifecycle (#256).
- Inbound Sources: Redis Stream/SSE/Kafka connector lifecycle and cost-gated disabled state (#256).
- Backup / Archives: full current backup family and portable sidecar boundary (#257).
- Inference: existing config/providers/audit surface remains covered.

The detailed route-family to UX-surface mapping is maintained in `.aiwg/design/fortemi-v2026-07-ux-integration-addendum.md`.

The route-family proof checklist is maintained in `.aiwg/design/fortemi-v2026-07-capability-surface-matrix.md`.

### 4.4 Agent Tool Layer

Agent tools must be capability-aware:

- Existing tools cover notes, search, collections, concepts, archives, attachments, and jobs.
- New tools require explicit decision and tests before exposure: ingest, inference provider status/test, backup/archive diagnostics, incoming/inbound diagnostics, vision/audio, and call diagnostics (#258).
- Tool descriptions must not imply operations that are absent from the connected Fortemi server.

### 4.5 Compatibility / Coverage Layer

The route coverage inventory becomes a standing architecture control:

- Regenerate inventory from Fortemi source or running `/api/v1/operator/openapi.yaml`.
- Reject unclassified route families in CI once the verifier is formalized.
- Require every P0/P1 route family to be covered, partial with issue, or documented exclusion with rationale.
- Keep `docs/openapi.json` from acting as sole source of truth until it is canonical OpenAPI object shape.

Route inventory and interoperability are separate controls. HotM uses these conformance axes:

| Axis | Producer authority | HotM obligation | Passing evidence |
| --- | --- | --- | --- |
| Route inventory | Fortemi router/OpenAPI paths | Classify every route as consumed, deferred, or excluded. | Generated inventory with no unclassified route. |
| HTTP schema/semantics | Fortemi canonical OpenAPI | Pin the producer revision, detect breaking schema changes, and verify typed client serialization/deserialization. | OpenAPI diff plus consumer contract tests. |
| Realtime semantics | Fortemi canonical AsyncAPI | Consume the declared top-level event envelope and payload catalog without reinterpreting unknown events. | AsyncAPI diff plus SSE/WS fixture tests. |
| Portable data | Fortemi canonical Knowledge Shard schema and profile registry | Submit only declared profiles, validate version negotiation, and report unsupported or lossy imports. | Cross-repository golden round trips. |
| Runtime compatibility | `GET /api/v1/system/compatibility` | Enforce contract revision, server API revision, and minimum supported client before enabling production actions. | Compatibility matrix tests. |
| Authentication | `fortemi-auth` claim contract | Keep Rust and Node verifiers aligned to the same versioned fixtures; fail closed on unknown contract versions. | Cross-language fixture suite and downstream receipts. |

### 4.6 Canonical Contract Consumption

- **OpenAPI:** Fortemi owns the canonical generated document. HotM pins its checksum or source revision and treats route presence as only the first gate. Breaking request, response, status, security, or nullability changes block release until the client and fixtures are updated.
- **AsyncAPI/SSE:** Fortemi owns the event envelope and catalog. HotM consumes the top-level `event_type`, event identifier, timestamp, memory/tenant scope, structured actor, entity references, correlation/causation IDs, and payload version as declared. Unknown events remain explicitly unknown with bounded diagnostics; they are not coerced into a known event such as `QueueStatus`.
- **Knowledge Shard:** Fortemi owns shard schema versions, `min_reader_version`, profile identifiers, component rules, counts, checksums, and attachment sidecar rules. HotM must not label a backup portable or lossless until a server-export -> HotM -> server-import golden round trip preserves declared identities, relationships, null/tombstone semantics, timestamps, and attachment bytes.
- **Compatibility:** a successful HTTP response is insufficient. HotM must compare compatibility contract revision, server API revision, declared minimum client, capability state, and auth requirements before enabling mutations.
- **Auth:** `fortemi-auth` is currently the specification authority, not a proven runtime dependency. HotM's Node verifier remains independently implemented and cannot claim parity until both implementations pass the same versioned fixtures.

#### Realtime Consumer Implementation (HotM #268)

HotM's shared realtime boundary is implemented in `ui/src/api/events.ts` and
`ui/src/services/realtimeEventBus.ts`. It consumes the actual Fortemi
`EventEnvelope` top-level fields, including structured actor, entity references,
correlation/causation IDs, and payload version. Exact namespaced catalog entries
map into bounded UI buckets; exact legacy `ServerEvent::event_type` values remain
supported for WebSocket compatibility. No substring or fuzzy event matching is
permitted, and unrecognized input remains `Unknown`.

The catalog fixture and source verifier pin this behavior to delivered sidecar commit
`5ea08229c9f1565122df5f8e6906e89d98dc7e75`. The verifier extracts all 48 names
from `ServerEvent::namespaced_event_type` after validating the source checksum,
then compares the exact set with the consumer fixture. The fixture also pins the
AsyncAPI generator source and the reproducible canonical YAML digest
`f6a6fbc39af52b713b6f5c40dbb6e46baeb8a1b352a19288e79073863766bdf4`.
Those source and generated-document digests are byte-identical to the earlier
`98c9b29deee43b9c5bd96278f1f96837595882cd` receipt. The cross-repository
verifier runs for pull requests and delivered `main` revisions.

#### Knowledge Shard Consumer Implementation (HotM #269)

`ui/src/api/knowledgeShard.ts` is the local fail-closed boundary for the
Fortemi-owned `core-v1` profile. It performs gzip/TAR manifest inspection with
a 1 MiB manifest bound and validates exact format, profile, strict
schema/minimum-reader versions, supported component inventory, counts, and
checksum declarations before `ui/src/api/backup.ts` submits an upload. The
accepted schema window is the exact registered migration chain `1.0.0`,
`1.1.0`, and `1.2.0`; other same-major versions and next-major inputs remain
unsupported. Export requests use only the delivered `include` parameter; the
former consumer-only `format` and `include_deleted` parameters are not sent.

Backup Manager displays the declared profile/schema and renders producer or
local validation failures without claiming full recovery. The machine receipt
pins contract revision 19 and all three core manifest fixtures at Fortemi
commit `48bc0a0bd68fd9e4eeb742c5af8a54207cbcc425`; the current 1.2 manifest
SHA-256 is
`246b89d6ca1d2e2c4a19b650e4cebe7825b69d39306280e281f4a94c80c2b008`.
The visible clean-server and repeated-import semantic receipt remains scoped to
`core-v1`; it does not establish attachment-byte or richer-profile recovery.

#### Exact full-v1 Recovery Extension (HotM #272)

The `core-v1` migration window remains intact. A distinct recovery path now
accepts only the revision-21 advertised opt-in `2.0.0/full-v1`, pinned at
Fortemi commit `48bc0a0bd68fd9e4eeb742c5af8a54207cbcc425` with the advertisement,
runtime, and paired receipts. Its local streaming TAR inspector bounds
compressed size (50 MiB), uncompressed size (200 MiB), entries (64), entry
size (50 MiB), manifest size (1 MiB), and entry-name length (255 bytes), and
requires the complete 33-component, 34-count-field, and 33-checksum inventory.

Full export is a pass-through byte stream from Fortemi to an operator-selected
file-system writable. Full import is a two-stage server transaction: signed
zero-mutation dry-run first, then the same archive is submitted for mutation
only after preflight succeeds. Fortemi remains responsible for signature
trust, component/blob digest and length, sidecar reference, presence-semantic,
and clean-destination transactional validation.

The authoritative evidence is
`ui/src/api/contracts/fortemi-knowledge-shard-receipt.json`; it explicitly
sets `fullV1Interoperability=true` only for the named exact cell and keeps
`suiteWide` and `completeBackup` false. Immutable sidecar
`sidecar-336df3ed834b` emitted `signature.json`; the released HotM streaming
consumer passed it unchanged to a public-key-only clean Fortemi destination.
Required-signature dry-run, two imports, exact 33-component/34-count-field and
attachment-byte re-export, plus eight zero-mutation rejection classes passed.
The earlier unsigned preflight remains a historical receipt, not the current
disposition.

The revision-21 verifier rejects unknown revisions, missing or altered opt-in
advertisement, unsupported profile tuples, and evidence checksum drift.
`record-v1` remains unsupported; the scoped claims remain
`suiteWide=false` and `completeBackup=false`.

#### Compatibility Runtime Admission (HotM #244/#286)

The UI and agent-proxy pin Fortemi commit
`306bae55a41eff7e4f8b8349304765322865e6cc`, the producer
`platform-matrix.json` profile, and the response implementation source in
`fortemi-system-compatibility-receipt.json`. The verifier checks both consumer
receipts byte-for-byte and validates the pinned producer Git objects. This is
profile/source evidence, not a standalone response-schema claim.

The compatibility client enforces schema `1`, revision `2026-07-06`, Fortemi
API range `>=2026.7.0 <2027.0.0`, SemVer 2 precedence, and the producer's
minimum HotM client before capability normalization. Startup begins a cached
preflight without blocking rendering. Every JSON, multipart, streaming,
root-OAuth, legacy-client, and agent-tool mutation awaits the same admission
decision before dispatch. Typed malformed, unknown, too-old, too-new,
minimum-client, unavailable, and auth-contract failures block with zero remote
mutation while reads and local UI remain available.

Auth admission branches on `auth.mode`. Hosted OAuth requires the existing
exact contract `1.1.0`, profile `rust-node-jwt-v1`, and authority release
`v2026.9.0`. External OIDC requires verifier contract `3.0.0` or `4.0.0`,
profile `rust-node-jwt-v1`, a valid HTTPS issuer, a nonempty array of nonblank
string audiences, and boolean `local_oauth_disabled`; it requires no hosted
authority tuple. External OIDC and local OAuth require `required=true`,
`oauth_issuer_configured=true`, and `tenant_context_available=false`.
Anonymous local admission retains `required=false`. Unknown modes and unknown
verifier contracts fail closed with `unsupported_auth_contract`.

HotM #321 consumes Fortemi/fortemi#1203's additive auth discovery separately at
`06ed87f8a0d2a23c68eebae547f3aa58463611d3`. Both compatibility receipts pin
`system_compatibility.rs`, `authentication.md`, and the byte-identical producer
`contracts/openapi/fixtures/system-compatibility-auth.json`. The producer fixture
advertises verifier `3.0.0`; `4.0.0` is an explicit consumer allow-list entry.
UI normalization retains the discovery fields; agent-proxy returns them in its
existing camelCase metadata convention. The existing UI admission cache and
error types now live in small modules re-exported by `systemCompatibility.ts`.
This changes compatibility discovery only; sign-in and token handling are
unchanged. REQ-017 runtime verifier parity and hosted isolation remain separate.

## 5. Data and State Impact

| State | Impact |
| --- | --- |
| Chat stream messages | UI needs incremental draft state, terminal state, cancellation state, and fallback state. |
| Ingest tokens | Copy-once or short-lived handling; never persist or render token after creation unless explicitly acknowledged. |
| Ingest cursor | Resume hint only; server remains authoritative. |
| Incoming webhook secrets | Show once at creation or never show raw secret after registration. |
| Inbound source credentials | Redacted in all UI and logs. |
| Knowledge Shard and sidecar metadata | Display declared profile/version and any loss report; do not claim portability, losslessness, or byte restoration until cross-repository golden tests pass. |

## 6. Security Architecture Delta

- Treat incoming receiver HMAC secrets, ingest bearer tokens, API keys, connector credentials, OAuth tokens, tenant identifiers, KMS identifiers, and private file/object paths as sensitive.
- Unknown compatibility state disables production actions.
- Compatibility admission is cached per configured server; changing server configuration recreates the client and decision.
- Preview capability state permits fixture/demo rendering only, not production mutation.
- Agent tools must not bypass UI capability gates for production-affecting operations.
- Stream error payloads must be sanitized before rendering or logging.

## 7. Deployment / Compatibility Impact

HotM must support at least these server profiles:

| Profile | Expected behavior |
| --- | --- |
| Older local sidecar | Core workflows remain available; new route families disabled/unavailable. |
| Fortemi v2026.7.1 local/bundle | Current route inventory applies; all covered/partial/gap states visible. |
| Hosted/single-tenant | Compatibility guard and auth role/scope gates decide enabled controls. |
| Inbound sources disabled | Connector controls render disabled/cost-gated state. |
| Intel/vLLM deployment | Inference config/status should represent provider state; HotM does not manage host vLLM deployment directly. |

## 8. Risks and Mitigations

| Risk | Mitigation |
| --- | --- |
| Route inventory drifts from Fortemi implementation | Regenerate inventory from source or `/api/v1/operator/openapi.yaml`; fail on unclassified families. |
| Streaming endpoints hang UI state | Shared stream reader with terminal-event and abort tests. |
| Advanced features break local-first workflows | Capability-gated disabled states; sync chat/core notes fallback. |
| Secret leakage in Admin or agent tool output | Redaction tests and copy-once token/secret handling. |
| Overstated portable shard support | Backup UX must state current reference-only import/export boundary. |
| Route coverage mistaken for compatibility | Report route, OpenAPI, AsyncAPI, shard, compatibility, and auth gates independently. |
| Event envelope drift | Pin AsyncAPI revision and exercise server-owned envelope fixtures over both SSE and WS paths. |
| Auth contract drift | Pin claim-contract version and run the same fixture manifest in Rust and Node before release. |

## 9. Open Architecture Decisions

| Decision | Issue |
| --- | --- |
| Implement or explicitly exclude ADR-011 proposed vision/audio/call dispositions | #259 |
| Preserve route-level mixed-disposition support for covered call detail while Twilio realtime remains excluded | #253 |
| Which new Fortemi operations become agent tools | #258 |
| Whether route inventory is source-derived, live `/api/v1/operator/openapi.yaml` derived, or both in CI | #253 |

## 10. Acceptance

### Supported-Platform Consumer Conformance

Fortemi owns and enforces the OpenAPI, AsyncAPI, authentication,
compatibility, live persistence, and Knowledge Shard contracts. React/core and
HotM consume those pinned contracts; HotM does not define an alternate schema
or server policy.

The authority-owned platform matrix requires the same authenticated,
receipt-producing consumer journey on Linux x86_64, Linux arm64, and native
macOS arm64 on `mutsu`. Linux arm64 executes in mutsu's native Colima VM and
uses the immutable `aarch64-unknown-linux-gnu` Fortemi sidecar. Windows is the
only deferred operating system because no Windows execution authority is
available; [Fortemi #1096](https://git.integrolabs.net/Fortemi/fortemi/issues/1096)
owns that future native Windows validation without weakening the required
Unix cells.

HotM `2026.7.1` consumes Fortemi runtime
`5ea08229c9f1565122df5f8e6906e89d98dc7e75` (`v2026.7.19`),
React/core `5cab4ea2d3d4bb985ea0d38f8bcb1ea790b32cf7`
(`@fortemi/core@2026.7.15`), and immutable sidecar
`sidecar-5ea08229c9f1`. The Fortemi authority-owned matrix binds those inputs
to the exact HotM release commit and is the source of the three platform
receipts and required aggregate. The consumer does not redefine that
authority.

These receipts prove the declared contract surface and exact
`2.0.0/full-v1` path only at their bound revisions. They do not prove a
launched GUI or native dialogs, complete backup, universal portability, or one
schema spanning the AIWG static index, Knowledge Shard transfer, and live
Fortemi persistence planes.

This addendum is accepted when:

- Route inventory remains regenerable with zero unclassified route families.
- P0/P1 gaps are tracked by issues with acceptance criteria.
- The v2026.7.1 API test addendum defines verification for covered, partial, gap, decision-needed, and documented-exclusion statuses, with the current baseline at zero gap and zero decision-needed rows.
- Implementation PRs update this addendum or supersede it when route families move between statuses.
- Implementation follows the roadmap dependency order so shared stream transport, capability guards, and redaction patterns are established before dependent UX and agent tools claim coverage.
- Route-family proof expectations stay aligned with `.aiwg/design/fortemi-v2026-07-capability-surface-matrix.md`.
- OpenAPI, AsyncAPI/SSE, Knowledge Shard, compatibility negotiation, and auth fixture gates are reported independently and pass for the release pairing.
- The compatibility profile/source verifier and UI/agent-proxy mutation denial tests pass before runtime compatibility is marked green.
- Documentation and UI never equate `covered` route status with schema compatibility, semantic compatibility, or lossless data portability.

### OpenAPI Consumer Boundary

`ui/src/api/contracts/fortemi-openapi.yaml` is an exact consumer copy of
Fortemi commit `5ea08229c9f1565122df5f8e6906e89d98dc7e75`,
`contracts/openapi/openapi.yaml`, SHA-256
`9d2d5ea05f21a71d416d713a5cadd2c4f76086a3494105280d50ec328c4056fd`.
`.aiwg/testing/scripts/verify-fortemi-openapi-contract.mjs` compares the copy to
the producer Git object, validates OpenAPI metadata and security, fingerprints
all delivered operations and component schemas, runs focused breaking
mutations, and writes an exact producer/consumer CI receipt.

The executable UI boundary validates the typed call response and
`ProblemDetails` error schema. It corrected `ui/src/api/calls.ts` from unrelated
media transcript fields to the producer-owned `TranscriptSegment` shape. The
gate fails closed on unaccepted contract versions or semantic drift and
coordinates with the compatibility gate rather than replacing it.

The current artifact has 257 schema-bearing responses across 563 entries and a
schema-bearing shared RFC 9457 rate-limit response on all 251 operations. The
verifier rejects any operation that loses this shared boundary. Focused typed
success coverage remains limited to producer-declared schemas and does not
infer payload types from response descriptions.

### Operation, Event, and Browser Evidence Update (2026-08-15)

`.aiwg/testing/scripts/fortemi-route-coverage.py --check` now generates an
OpenAPI operation matrix in addition to the route-disposition inventory. The
matrix keys evidence by HTTP method, path, and operation ID and evaluates route,
request, response, auth/context, UI, agent, and live-receipt dimensions
independently. At the pinned 251-operation baseline it reports 1 integrated,
249 partial, and 1 gap operation. Those counts are the architecture baseline;
the 188 covered route dispositions remain discovery evidence only.

The realtime boundary now validates all 48 pinned event schemas using
schema-derived positive fixtures and missing-required, enum, nullability, and
identifier-format mutations through both SSE and WebSocket decoders. Malformed
known events and unknown future events normalize to `Unknown` while preserving
bounded raw data. The packaged producer pin contains no producer-owned example
corpus; those fixtures remain schema-derived. The independent producer-corpus
gate below adds producer-owned examples without relabeling this receipt.

The deterministic mocked browser gate runs desktop (1280 px) and mobile
(390 px) projects with retries disabled. It publishes the exact HotM revision,
fixture/test digest, report, and failure media and is required by both publish
jobs. This gate verifies mocked UI integration only; live Fortemi and launched
Tauri receipts remain separate controls.

### Auth, Realtime, and Umbrella Boundary Update (2026-08-15)

The agent proxy now admits chat, privilege-sync, and confirmation requests
through compatibility-aware authentication before body parsing. Hosted mode
requires the pinned `2026.8.1` auth identity, an accepted claim-contract
version, RS256 issuer/audience/JWKS verification, tenant consistency, and an
identity-bound privilege session. Unknown auth metadata fails closed while the
producer-advertised `anonymous_local` profile preserves local workflows.
The signed `fortemi-auth` release and exact Rust/Node corpus receipts satisfy
the named contract profile only. Hosted promotion remains blocked on producer
runtime admission metadata and live tenant-isolation evidence.

#### Auth packaging and admission update (2026-08-24)

The public CE agent proxy owns the independently implemented Node verifier,
shared error/status mapping, reusable remote JWKS resolver, `TenantStore`
interface, and fail-closed unavailable default. Its executable composition root
now supplies an internal PostgreSQL tenant-registry adapter when a dedicated
least-privilege connection is configured. The adapter consumes Fortemi commit
`65a77ccd380e19f4fb23ff14286d7f9880fb8308`'s system-scoped ID/status lookup,
uses a parameterized UUID query, validates every returned field, and maps all
dependency or shape faults to authoritative `tenant_store_unavailable`/503.

Hosted mode performs active-tenant admission after cryptographic verification
for every request; missing, suspended, and soft-deleted tenants all produce
`unknown_tenant`, so response status and body do not enumerate registry state.
The consumer admits only contract `1.1.0`, profile `rust-node-jwt-v1`, signed
release `v2026.8.1`. The pinned signed producer source advertises that accepted
tuple. Promotion still requires a live Fortemi receipt proving
JWT to `AuthContext` to transaction-scoped tenant setting to forced RLS,
including cross-tenant denial.

Fetch SSE is the scoped realtime transport. Authorization,
`X-Fortemi-Memory`, tenant filtering, and `Last-Event-ID` are header/context
state rather than persisted credential query parameters. No event-type filter
means all events, and unknown events remain unknown. The legacy WebSocket is
allowed only for an explicitly advertised unscoped `anonymous_local` profile;
scoped WebSocket use remains excluded pending Fortemi #953.

The generated disposition ledger classifies all 251 pinned operations: 130 UI
workflows, 10 curated agent workflows, 5 external browser/native handoffs, 75
read-only operator diagnostics, and 31 documented protocol exclusions.
Privilege classes are 65 admin, 21 delete,
96 read, and 69 write. This is product-disposition evidence only and does not
alter request, response, auth, or live conformance. The #294 authority review
compared the pinned OpenAPI producer revision and current Fortemi
`48bc0a0bd68fd9e4eeb742c5af8a54207cbcc425`: both expose only authenticated
GET link/backlink reads. Direct user-authored link mutation is therefore a
removed product contract, not a deferred HotM client operation. HotM keeps
semantic and wiki-link creation server-owned and exposes no create/delete link
method, agent tool, prompt claim, or static API specification.

### Core And Operator Workflow Amendment (2026-08-16)

Issues #295 and #296 add two compatibility-admitted Admin surfaces backed by
exact pinned operations. The core lifecycle surface promotes 60 entries across
notes, provenance, collections, templates, document types, jobs, SKOS, and
graph workflows. The operator console promotes 76 entries across compatibility,
inference, health, storage, jobs, webhooks/inbound sources, backup/archive,
embeddings, and graph maintenance. After 18 overlaps, this is 118 unique
method/path/operation-ID tuples.

Both surfaces use bounded typed decoders, redacted receipts, independent
partial/unauthorized/unavailable/incompatible states, and confirmation for
every mutation exposed by the operator console or destructive core workflow.
Compatibility admission fails closed for remote mutation while local-only
workflows remain available. Mocked desktop/mobile receipts establish UI
behavior only. Operation-specific authorization, agent workflows, and live
Fortemi outcomes remain independent gaps, so these rows remain `partial` in the
operation conformance ledger.

Secret-bearing webhook/inbound creation, credential/key administration,
binary backup/archive transfer, and Knowledge Shard transfer are not promoted
by these amendments. They remain within #297's explicit authorization and
profile-specific verification boundary.

### Sensitive Operation Boundary Amendment (2026-08-16)

Issue #297 classifies exactly 41 credential, PKE, attachment/media, backup, and
TUS operations in
`.aiwg/security/fortemi-sensitive-operation-decisions-2026-08.md`. Five TUS
operations are typed UI workflows, five media reads are authenticated
browser/Tauri protocol handoffs, and 31 operations remain disabled documented
exclusions. The generated ledger records decision owner, enabled state,
rationale, blockers, and evidence for each row and CI rejects count drift or an
enabled exclusion.

Remote browser uploads use TUS for all file sizes. Browser/Tauri primitives
carry bytes directly; the legacy multipart attachment method, JSON/base64
database upload, and base64 Knowledge Shard import are disabled. Transfer
errors are reduced to bounded status classes before reaching UI, telemetry, or
generic error surfaces. Producer bodies, bearer artifacts, upload URLs, tenant
identifiers, local paths, and binary content are not rendered or forwarded to
the generic agent boundary.

This amendment does not promote API-key, OAuth, PKE, or underspecified backup
operations. Their pinned success responses or binary media declarations are
incomplete. The required public Rust workspace, CI, signed release, and shared
Rust/Node fixture receipts now exist, but they do not prove the producer OAuth
payloads, runtime admission metadata, or hosted persistence isolation. Local-only
workflows remain available when compatibility or auth admission fails closed.

### Agent Contract Reconciliation Amendment (2026-08-16)

Issue #298 adds a generated agent-evidence projection over 12 exact pinned
operations and enforces operation-ID/method/path identity for the 11 curated
primary agent operations. Agent metadata tests additionally require every
declared endpoint, including secondary note-tag and attachment reads, to exist
in the pinned operation ledger. The `get_related` implementation now uses the
canonical `GET /api/v1/notes/{id}/related` route and accepts its wrapped
`related` result without exposing the producer's context summary.

`POST /api/v1/jobs#create_job` is admitted only through the typed client and
the constrained, privilege-gated `revise_note` workflow. It is `partial`:
request and local agent evidence are conformant, response and auth/context are
partial, and UI/live remain gaps. No generic arbitrary-job agent input is
introduced. The aggregate matrix is 1 integrated, 219 partial, 0 gaps, and 31
documented exclusions, with 12 conformant agent dimensions. All 251 live
dimensions remain gaps because the authenticated asset workflow receipt is not
an immutable exact-operation receipt.


## Custom CA authority release integration (2026-09-07)

Fortemi/fortemi-auth#50 and Fortemi/fortemi#1144 introduce explicit custom PEM
trust roots for the server's discovery and JWKS HTTPS client. HotM consumes the
new exact authority release `v2026.9.0`, retaining contract `1.1.0`, profile
`rust-node-jwt-v1`, RS256 verification, and the unchanged authority corpus.
The UI and agent proxy must advance their admission receipts together with the
server's advertised tuple. Auth fixtures consume the vendored producer policy.

The current source and consumer conformance receipt is
`.aiwg/reports/fortemi-auth-node-conformance-receipt-2026-09-07.md`.
It pins signed authority `v2026.9.0` and server source
`088932c008af8e4f89ef6055ef85d700001c2dd5`; the canonical source verifier
passes. Server CI/release publication remain separate delivery gates. Earlier
dated receipts retain their original release identities and evidence scope.
Custom certificate configuration belongs to the Fortemi server deployment;
this change adds no browser certificate override. Live hosted authentication,
tenant isolation, and reauthentication/realtime recovery still require the
configured environment and a separate executed receipt.


## Independent live-server AsyncAPI authority (2026-09-07)

`fortemi-live-asyncapi-authority-receipt.json` independently pins the current
server's canonical AsyncAPI document and producer sources. Its verifier reads
exact Git objects, excluding only `info` metadata when comparing the complete
wire document against the packaged baseline. Existing 48-event payload fixtures,
validation rules, event catalog, and desktop sidecar provenance retain their
original identities and run their existing conformance gates. The new CI gate
rejects schema, channel, operation, server, protocol, source-hash, or fixture
coverage drift. This separates live-server compatibility evidence from packaged
sidecar delivery; neither source comparison nor fixtures prove live transport
execution. The live receipt must contain an immutable producer SHA before release.


## Hosted browser session binding (HotM304 / ITops727)

The browser decodes the canonical `fortemi:tenant_id` UUID only as a local
SSE filtering hint; the pinned server still verifies the bearer, issuer,
audience, expiry and tenant. Reloaded and replacement sessions derive their
filter from the current bearer. An unbound bearer reaches the server for its
real 401/403 response, but no authenticated event is dispatched without a
tenant filter, even if the endpoint responds 200. No client hint grants access.
The consumed hosted claim contract remains 1.1.0, authority commit
`cff36d293d73080c186e2f35115dd92a594982d2`; the API and event contracts are unchanged.

Regression evidence: `ui/src/api/__tests__/auth-context-hosted.test.ts` and
`ui/src/api/__tests__/events.test.ts`. Live acceptance remains the unchanged
`ui/scripts/qualify-hosted-realtime.mjs` against the isolated titan deployment.

## Producer-Owned Event Corpus (HotM #288, 2026-09-11)

Consume [Fortemi #1097](https://git.integrolabs.net/Fortemi/fortemi/issues/1097)
at the existing independent live AsyncAPI authority
`c3bfd40b275decd5a24c4e9a656d830a383b3de2`. The exact receipt pin is
`ui/src/api/contracts/fortemi-producer-event-fixture-pin.json`; its SHA-256 is
`2318bf0ff3ba2801929767c9417ed5cc0dd83ffb91ceae7276efcc8979b763aa`.
Producer manifest SHA-256:
`73ce991d31aba0bfaa7d126f9f8ca7cb42d9941fd65ecd67d4dba8d7a4faaada`.
Corpus SHA-256:
`ee09b909863b868b57c3bf95daa47d3e24f84eb7eb487c1d64c0ef40ef4dc6ad`.

The importer reads exact Git objects and verifies the receipt, manifest, all
48 raw fixture hashes, lexicographically concatenated corpus digest, four-schema
inventory, event/variant/schema mapping, envelope revision 1, and payload
revision 1. It compares the full live wire document with the packaged baseline
excluding only informational metadata. Imported JSON values preserve the Rust
producer envelopes; the consolidated HotM file is not an independent authority.

Required commands:

```bash
node --test .aiwg/testing/scripts/producer-event-fixtures.test.mjs
node .aiwg/testing/scripts/verify-fortemi-producer-event-fixtures.mjs ../fortemi
node .aiwg/testing/scripts/verify-fortemi-producer-event-transports.mjs ../fortemi .aiwg/working/producer-event-transports/receipt.json
```

The transport gate executes all 48 examples through EventSource, split-chunk
fetch SSE, and the production WebSocket message handler with canonical envelopes
and legacy payloads. It asserts exact payload and envelope metadata preservation,
including structured actors, nulls, identifiers, tenant, memory and timestamps.
Its receipt binds source/test/lockfile hashes, producer and catalog digests,
event/schema counts, each passed event per transport, and the hashed Vitest report.
The existing negative and unknown-event tests run in the same gate.

SDLC CI rejects byte, pin, mapping, revision, schema and decoder drift and uploads
the transport receipt. Legacy WebSocket fixtures do not grant scoped fallback:
admission still requires unscoped `anonymous_local`. Network boundaries are
mocked; this is not live authorization, tenant isolation, supported-platform,
sidecar replacement, Knowledge Shard, or suite-wide compatibility evidence.
The packaged sidecar and historical schema-derived receipts are unchanged.
[HotM #288](https://git.integrolabs.net/Fortemi/HotM/issues/288) remains open
until exact-source CI and delivery are verified. Suite NO-GO remains.

## v2026.9.10 API Inventory Amendment (2026-09-19)

The current consumer pin is Fortemi `v2026.9.10` source
`306bae55a41eff7e4f8b8349304765322865e6cc`. Its 202 OpenAPI paths contain
261 operations, while source extraction yields 211 routes across 36 families.
The route disposition is 193 covered and 18 documented exclusions. The
operation result is 1 integrated, 225 partial, 0 gaps, and 35 documented
exclusions; every live dimension remains a gap.

The selected-memory context resolver is a bounded typed shared-client surface.
The four bulk lifecycle-purge orchestration routes remain explicit exclusions;
they do not alter the separately contracted single-note purge control. This
amendment supersedes prior current-count statements without changing the scope
of dated historical receipts or the suite NO-GO.

## Archive event attribution (HotM #322, 2026-10-14)

Fortemi/fortemi#1204 at `b3ed9ee42e756093eccac7d03fcc99b3eeb6d2cd` adds optional `archive_name`
and `archive_schema` to EventEnvelope, retaining payload revision 1 and legacy
`memory`. HotM preserves these fields and matches a supplied `archive_schema`
strictly against the server-resolved canonical schema. Hosted sessions also
require canonical matching for legacy `memory`. The low-level decoder retains
explicit legacy tenantless name/schema matching for anonymous community
sessions; authenticated sessions bind verified tenants as described below.
Request headers retain the archive name; the consumer never derives a schema from a display name.

For authenticated modes, the shared realtime service resolves the verified `/me`
tenant when `auth.tenant_context_available === false`, then resolves archive context before
opening fetch SSE. Hosted sessions retain their existing tenant equality checks;
unbound sessions fail closed. Reconnects revalidate `/me` and retain only accepted
events in the `Last-Event-ID` cursor for the same verified tenant.
The producer fixture receipt and its AsyncAPI hash advance independently of
the packaged sidecar and existing live-authority baseline.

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
