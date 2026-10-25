# UI availability release profile

This is an explicit UI-only release profile for serving HotM independently while
a Fortemi backend is unavailable. It does not qualify API/auth/integration,
portable-data, native desktop, sidecar or Fortemi bundle behavior. The normal
stable release, desktop and bundle policies remain unchanged.

The source route is `.gitea/workflows/publish-hotm-ui-availability.yml`. It accepts
only a manual `workflow_dispatch` with `source_sha` containing the full 40-character
current-main commit, `prior_main_ci_run_id` identifying successful push-to-main
`ui-ci.yml` on that commit, and `profile_version` containing the availability CalVer
(for example `2026.10.1`). Select the exact annotated signed release tag as the dispatch
ref: `ui-availability-YYYY.M.P-<full40commit>`. The profile version is independent of the frozen UI package and desktop
versions. The existing UI manifest and both lockfile version fields must still
agree with each other; this profile changes none of them. The OCI version is the
availability profile version; its receipt separately records `uiSourceVersion`. The tag must peel to the supplied source and current main.
It must verify against the existing published release authority fingerprint
`9292EFCBB0EA41BECEEFDAFA9C1B8CE0E0E09C33`, using the public key in
`.gitea/keys/maintainers.asc`. A commit-key signature is insufficient.

The existing `tools/release/cut-tag.sh` and `tools/ci/verify-signed-tag.sh` accept
only stable `vYYYY.M.P` tags. They are unchanged and cannot create/verify this new
namespace. The separately named `tools/release/cut-ui-availability-tag.sh` and
`tools/ci/verify-ui-availability-tag.sh` use the existing vaulted release-key
custody and published release authority, while preserving the stable tools.
Do not bypass either profile wrapper with raw signing commands or infer signing
availability from this source. No tag, signing or publication has been performed while preparing this source.

After parent review, clean-source delivery and green main CI, the tag-cut route is:

```bash
tools/release/cut-ui-availability-tag.sh 2026.10.1 <full40commit> <actual-main-CI-run-ID> /absolute/private-evidence/main-ci-response.json
```

The CI response output must be new and outside the clean source checkout, in an
existing caller-owned mode0700 directory. The wrapper receives `GITEA_TOKEN` only
at execution through the approved existing custody, fetches only
`https://git.integrolabs.net/api/v1/repos/Fortemi/HotM/actions/runs/<digits>`,
supplies its authorization header through FD3, preserves the actual JSON, then
clears that token before signing. Credential values never enter curl/Git process
arguments; Git checkout authorization uses its internal config environment. The workflow
independently fetches the same fixed endpoint using its repository job token.
Both reject absent/mismatched IDs, workflow path other than
`ui-ci.yml@refs/heads/main`, event other than `push`, branch other than `main`,
source different from the exact candidate, status other than `completed`,
conclusion other than `success`, or a noncanonical authoritative run URL.

The checked-in negative fixture `scripts/ci/fixtures/gitea-non-ui-run-90677.json`
is an actual successful release-mirror/schedule run supplied by the parent to
establish response field shape; tests require it to be rejected. It is not UI CI
approval. Positive test data uses an explicitly synthetic source/run. No green
run is claimed for the uncommitted candidate. After the wrapper signs and
verifies, parent pushes only that exact UI tag and dispatches the workflow on it
with all three inputs. No broad tag push or stable `v*` tag is used.

Configure `HOTM_UI_AVAILABILITY_ACTOR` to the authorized Gitea actor. The authorized actor for parent configuration is `roctibot`; it is not defaulted
in source. Empty or mismatched actors fail the job guard; repository/server must be the authoritative
`Fortemi/HotM` at `https://git.integrolabs.net`. Configure
`HOTM_UI_MULTIARCH_BUILDER` to a separately provisioned CI Buildx builder. The
workflow rejects missing builders and requires observed native Linux amd64 or
arm64 worker capability. JS build RUN steps use `BUILDPLATFORM`; the target
runtime stage has COPY instructions and no RUN. This assembles both target
architectures without requiring target-platform Node/shell execution under QEMU.
It does not install binfmt/QEMU images or assert that base-image pins already
support both target platforms. Actual two-platform build and
published descriptor evidence are required.

The release runs UI CI itself on the exact signed source before publishing:
unchanged ordinary publication policy/tests, this profile's policy/tests, clean
UI install, typecheck, single-worker coverage, realtime tests, the existing audit
gate, UI build, and existing mocked browser receipt checks. Every required job
must succeed; skipped or accepted dispatches are not passing CI. These checks need
no operational backend. The prior current-main CI guard is a separate mandatory real server read, not
a substitute for these profile checks or an operator-supplied success flag.
Publication rechecks current main before building. Source identity remains fixed
if main advances afterward; the observation is not a lock on future main changes.

Only `docker/ui/Dockerfile` is built, for `linux/amd64,linux/arm64`. It publishes:

- `ghcr.io/fortemi/hotm-ui:ui-availability-YYYY.M.P-<full40commit>`
- `git.integrolabs.net/fortemi/hotm-ui:ui-availability-YYYY.M.P-<full40commit>`

No `latest`, ordinary version, branch/rolling alias, agent-proxy, desktop or
Fortemi bundle artifact is published. A source SHA identifies this availability
release without overwriting a previously published ordinary version. The workflow
refuses a pre-existing availability tag in either registry, and serializes its own
publications. The unique full-source namespace, configured actor and serialized publisher
reduce accidental collisions; the client absence check is not registry-side
atomic write-once enforcement. Deploy and record the actual immutable digest,
which is authoritative even on registries with mutable tag pointers. Preserve partial dual-registry failures. Do not
rerun an existing immutable image tag to repair it silently.

Publication uses the existing `ci/vault-fetch.registry.spec` custody mechanism.
The tag cutter additionally needs an approved execution-time `GITEA_TOKEN` with
read access to this repository's Actions runs; the workflow uses its repository
job token for this read. No API response/authentication was fetched by the author.
Required registry-custody configured names are `VAULT_ADDR`, `VAULT_CI_ROLE_ID`,
`VAULT_CI_SECRET_ID`, `GH_PUBLISH_TOKEN_VAULT_PATH`,
`GH_PUBLISH_TOKEN_VAULT_FIELD`, `BUILD_REPO_TOKEN_VAULT_PATH` and
`BUILD_REPO_TOKEN_VAULT_FIELD`. The fetched registry token names are
`GH_PUBLISH_TOKEN` and `BUILD_REPO_TOKEN`. No values were read or qualified during
source preparation. Login configuration is placed in a temporary Docker config
and removed afterward; `BUILDX_CONFIG` retains the provisioned builder definition
when the Docker login config changes. Parent must qualify that builder against
the runner/default Docker context, rather than assume a remote context exists; signing-key custody remains separate.

The publication artifact includes `hotm-ui-availability-receipt.json`, Buildx
metadata, both registry indexes, both observed tag digests and actual builder
capabilities. Both indexes must contain exactly one Linux amd64 and one Linux
arm64 descriptor; both tag digests must equal the built index digest. The receipt
binds source, profile, version, tag, actor and run ID. These are image-build and
registry readback receipts; ARM/AMD runtime, site provisioning, browser behavior
against the deployed service and backend conformance need subsequent real evidence.

Before launch: independent review of these exact workflow/policy bytes; qualified
UI tag-cut custody route; current-main green CI and parent UI acceptance; actual builder
provisioning/architecture capability; registry digest readback and custody.
No successful CI, signature, architecture run or image publication is claimed by
these source files. Policy verification commands for the parent’s bounded check
are `node scripts/ci/verify-ui-availability-policy.mjs` and
`node --test scripts/ci/test-verify-ui-availability-policy.mjs`, alongside the
unchanged ordinary container-release policy suite.

## Static UI deployment

Deploy only a successfully published immutable index/platform digest. Set
`VITE_UI_MODE=static` explicitly; the image defaults to the ordinary full mode.
Route the public HTTPS host to container port8080 and use `/static-readyz` as
the static-content probe. Run as the verified UID101, with a read-only root
filesystem and writable `/tmp` (for example an owned emptyDir with fsGroup101).
The entrypoint writes public runtime configuration under `/tmp/hotm-ui`.

Keep `/api` and auth paths BFF-owned or return503 until that service is ready;
never route them directly to Fortemi or count SPA fallback HTML as API health.
Verify actual deployed ARM startup, HTTPS index and hashed assets, navigation
and zero backend/auth requests while static mode is selected. This is the UI
availability milestone; authenticated graph/data access remains separate.
