# HotM build cache reuse

The helper runs the supplied build or validation on every invocation. Cached
compiler artifacts and npm tarballs are accelerators, never validation receipts.
Existing cross-platform setup-node/rust-cache actions and macOS Cargo/rustup homes
remain in place. No new Gitea cache action/API dependency is introduced.

## Local invocation

Use these commands **inside** Titan's detached, bounded local-test runner after
the parent grants the single native slot. Read suite
`.aiwg/testing/local-test-safety.md`; the helper does not create namespaces,
limit memory, grant network, admit Docker, or replace that runner. Keep its
one-job lock and existing CPU/RAM/no-swap/network/device limits. Bind the chosen
owned cache directory using the runner's `--cache-dir` option and keep the
checkout writable for output receipts. Never run bulk builds in a terminal.

```sh
# Payload commands; these are not authorization to bypass the bounded runner.
export HOTM_CACHE_ROOT=/path/to/owned/hotm-cache
export HOTM_CACHE_ENVIRONMENT_ID=titan-approved-toolchain-image-digest
cd ui
node ../scripts/ci/build-cache.mjs npm -- npm ci
node ../scripts/ci/build-cache.mjs npm -- npm run build
# After native dependencies/toolchain and pinned sidecar are staged:
node ../scripts/ci/build-cache.mjs tauri -- npx tauri build --verbose
cd src-tauri
node ../../scripts/ci/build-cache.mjs rust command-core -- cargo test --locked --message-format=json-render-diagnostics local_file_ -- --nocapture
```

`npm ci` always recreates `node_modules` from the lock. Only its download cache
is reused; install scripts, typechecks, builds and tests still execute. Missing
packages fetch normally when network is authorized, or fail normally offline.
No dependency installation or network permission is implied by this helper.

Without `HOTM_CACHE_ROOT`, use the ignored checkout-local `.hotm-cache` tree;
this can reuse work within a checkout/job, but does not survive disposable CI
workspaces. Rust keys include the actual rustc commit/host, Cargo, C compiler,
SDK/system package versions, OS/architecture, selected target, compilation arguments
including feature/profile/target flags (Cargo test filters and harness arguments
do not create separate compiler caches), manifests/lock, Tauri/sidecar config, relevant
Rust environment and optional `HOTM_CACHE_ENVIRONMENT_ID`. Cargo fingerprints
still decide artifact freshness after source edits. CI/macOS concurrency defaults
and explicit `CARGO_BUILD_JOBS` are inherited.
Titan local invocations keep the bounded runner’s jobs=1 and CPU limits; the
helper grants no additional resource authority. Registry/toolchain homes remain
unchanged; credentials are never copied into
the new cache. Configure any separately persisted Cargo registry/git download
mounts on the trusted runner, rather than persisting a credential-bearing entire
Cargo home. Change the environment ID when replacing the native builder image
or linker/system configuration not represented by the captured versions.

## CI storage and trust admission

Set repository variable `HOTM_CACHE_ROOT` to an already provisioned path visible
inside **trusted-only** job containers. A host directory existing outside the
job container is insufficient. Administrators must verify the installed runner
version, supported volume configuration and allowlist (`container.valid_volumes`)
before mounting it. Do not replace the installed runner, pin a new builder, or
assume actions/cache v4/API-v2 support to enable this change.

A PR must never receive the trusted cache mount or Docker socket. Use separate
runner registrations/pools with restricted mount allowlists, trusted-event
admission and no PR access to the trusted pool. A label or environment flag by
itself is not a security boundary. Leave the variable unset until this isolation
is established; checkout-local reuse works meanwhile. Helper trust checks reject
PRs, develop, unknown CI events and non-release tags, but malicious PR code can
bypass a helper: runner isolation supplies the actual boundary. CI root reuse is
limited to push/create/manual main or version release tags. No PR saves to that
root. Existing cross workflow cache actions are unchanged.

For trusted CI containers, mount only the owned cache directory into the existing
builder environment. Retain runner capacity 1, existing namespace isolation and
CPU/RAM/no-swap bounds. Enforce a host filesystem quota for this mount (for
example 24 GiB with helper retention 20 GiB), plus the separately bounded
BuildKit daemon storage; helper eviction is a post-command retention bound,
not a hard cap on peak build size. CI provisioning and quota verification are
administrator/parent tasks, not performed by this source change.

The existing mutsu SSH workflows already serialize the entire remote build with
`mutsu-build-lock.sh`. They now keep npm/targets in
`/Volumes/build/hotm/cache/hotm-build-cache-v1` while retaining
`/Volumes/build/bt6/cargo` and its rustup toolchain. Receipts are collected before
the existing per-run checkout cleanup. Shared target paths never enter that
cleanup. macOS trust relies on the existing main/tag-only SSH jobs and restricted
credentials; do not expose that SSH authority to PR jobs.

## Retention, failures and clean rebuilds

`HOTM_CACHE_MAX_BYTES` defaults to 20 GiB across entries under the **new**
`hotm-build-cache-v1` subtree. A root-wide atomic directory lock serializes helper
users and eviction across identities. Occupied or stale optional cache locks warn
and run the real command once with
a fresh private temporary cache (`lockOccupied=true`); the other writer’s lock
and files are never removed or reused. Locks are never reclaimed using container
PIDs. After a crash, an operator checks the owning
job/process and removes only the owned stale lock. Never remove another lane's
lock or cache. Old npm/Cargo/BuildKit caches are not swept by this helper.

Failed identity/tool/SDK probes or invalid cache budgets warn and fall back to
a fresh private temporary cache; the real child decides dependency availability
and build success. Probe failures do not become validation success.

Unavailable/unwritable storage falls back to a fresh temporary cache and still
runs the command once. A failed command keeps its nonzero exit code; cache
presence cannot change it to success. Native lockfile mutation rejects acceptance.
Successful Tauri builds require fresh nonempty bundles. Only the private or
cache-locked compiler target’s bundle directory is cleared before packaging.
The repository output is preserved until a successful build produces fresh
artifacts. A separate checkout output lock protects staging: copy to a sibling
temporary directory, then rename into the existing workflow artifact location,
with the previous output retained for rollback. Missing bundles, output lock
contention, required copy or rename failures reject acceptance even if the child
exited 0. Downstream consumers must require helper success before using the
published path. No failed build can accept old artifacts.

Optional metadata, trimming, telemetry, cleanup and BuildKit export failures
warn and preserve the child status. Atomic metadata writes and a recoverable
`layers-prev` generation protect prior good cache state; an oversize active
entry skips image rotation and warns. Retention is best effort, so the host
quota remains necessary. Required artifact staging is never downgraded to a warning.

Set `HOTM_CACHE_COLD=1` (locally or as CI repository variable) to bypass managed
caches without deleting working caches. Rust uses a fresh target and no compiler
wrapper; npm uses fresh downloads; images pass `--no-cache`. Existing Cargo
registry/toolchain downloads still apply: this is a cold compilation/build-layer
run, not a network/download benchmark. The flag is forwarded to mutsu.

## Image reuse and metrics

Release-only UI/bundle publication uses the existing `hotm-builder` explicitly.
The helper imports a local BuildKit OCI cache when its index exists, exports to
a fresh `layers-next` directory with `mode=max`, and rotates it only after a
successful command/export and optional bookkeeping. Renames retain `layers-prev`
for crash recovery; this is recoverable rotation, not a single atomic directory
swap. The next locked invocation restores a missing `layers` from that generation.
At most two completed layer generations are retained, subject to the host quota.
Failed exports are best effort; a failed build never replaces a good layer cache.
Pinned base images and existing publication/signing/tag gates stay unchanged.
No new builder or daemon resource authority is granted. Confirm the existing
builder driver supports local cache export and retains approved daemon limits
before release validation. npm dependency layers precede source copy; volatile
release label arguments are confined to the runtime stage.

Receipts live at `ui/test-results/build-cache/*.json` and are uploaded even after
failures. `entryPresent` only reports an identity record. `counts.npmHit/Miss/`
`Revalidated` count npm HTTP cache log records; Cargo JSON counts artifact
messages with `fresh=true/false`, not unique crates; verbose Cargo counts are
separate line counts. Absent Cargo records yield `cargoTelemetry=unavailable`.
BuildKit CACHED and DONE are separate records, not a hit ratio. `commandSeconds`
measures the child command; `elapsedSeconds` includes helper cache/staging work.
Compare the same source, toolchain, platform and flags across serialized warm
and cold runs. Keep full required validation and report command exits separately
from cache counts. No performance improvement has been measured by this change.

## Parent validation queue

Run change-scoped checks through the suite bounded runner, one job at a time:

```sh
node --test scripts/ci/test-build-cache.mjs
bash scripts/ci/test-mutsu-build-lock.sh
bash scripts/ci/verify-mutsu-workflows.sh
node scripts/ci/verify-container-release-policy.mjs
node --test scripts/ci/test-verify-container-release-policy.mjs
```

Then parse changed workflow YAML using the parent's already staged parser, check
Tauri command receipt compatibility, and authorize one exact-source npm/native
warm/cold sequence and image verification with the existing admitted builder.
Linux and macOS acceptance and runner-mount trust/quota checks remain separate.
Full CI/release gates remain required; no CI was dispatched for preparation.

References: [Gitea runner configuration](https://docs.gitea.com/runner/2/configuration/),
[Docker local cache](https://docs.docker.com/build/cache/backends/local/),
[Tauri CLI](https://v2.tauri.app/reference/cli/). Runner documentation is a
configuration reference, not evidence of the installed runner version.

A source-only [trusted-runner overlay example](../../ci/hotm-cache-runner.example.yaml)
shows the container mount and limits. It requires adaptation to the installed
runner and existing resource policy; it is not an applied configuration. The
separately admitted UI-availability publisher retains its existing pinned
builder, external admission checker and timeout/resource custody. This change
improves its shared UI Dockerfile dependency-layer ordering; wrapping that frozen
publisher client requires its admission owner to requalify it and is not claimed
here. Legacy UI/bundle release workflows receive the explicit local export path.

Source correction fixtures additionally cover occupied/stale locks, probe and
budget failures, metadata/trim/export/rotation/receipt faults, oversized exports,
missing fresh artifacts, mandatory copy/rename and output-lock failures, native
lock mutation, compilation-key sharing and inherited job bounds. These are
source fixtures pending parent execution; historical guard results do not
validate the corrected source or establish a cache hit or speedup.
