#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function availabilityIdentity({ ref, source, version, actor, allowedActor, repository, server }) {
  assert.match(source ?? '', /^[0-9a-f]{40}$/, 'full source SHA required');
  assert.match(version ?? '', /^[0-9]{4}\.(?:[1-9]|1[0-2])\.(?:0|[1-9][0-9]*)$/, 'stable CalVer required');
  assert.equal(repository, 'Fortemi/HotM', 'authoritative repository required');
  assert.equal(server, 'https://git.integrolabs.net', 'authoritative server required');
  assert.ok(allowedActor && actor === allowedActor, 'configured release actor required');
  const imageTag = `ui-availability-${version}-${source}`;
  assert.equal(ref, `refs/tags/${imageTag}`, 'signed availability tag must bind version and full source SHA');
  return { imageTag, source, version };
}

export function checkAvailabilityWorkflow(text, publisherText = '') {
  const v4 = '/home/roctinam/dev/fortemi-suite/.aiwg/working/hotm-online-20261023/ui-independent-deploy-20261025/builder-draft/publication-proposal-v4';
  const client = `${v4}/check-publication-client.py`;
  const header = text.split('\njobs:', 1)[0];
  assert.ok(header.includes('  workflow_dispatch:'), 'explicit release dispatch required');
  assert.ok(!/^\s+(?:push|create|pull_request|workflow_run|schedule):/m.test(header), 'automatic/branch publication forbidden');
  assert.ok(!/--header\s+["']Authorization:|git -c ["']http\.extraHeader/.test(text + '\n' + publisherText), 'credential values must not be passed as process arguments');
  assert.ok(!/hotm-bundle|docker\/bundle|:latest|--allow/.test(publisherText), 'publisher must preserve UI-only immutable tags');
  assert.ok(!/continue-on-error:|if: always\(\).*publish|hotm-bundle|docker\/bundle|:latest|--allow/.test(text), 'publication bypass, bundle or mutable tag forbidden');
  assert.ok(!/publication-proposal-v[123]\//.test(text + '\n' + publisherText), 'previous publication controller forbidden');
  for (const fragment of [
    `${v4}/evidence/serve/docker-config/buildx`,
    `'e00d39ecbc11cb319e848fbaf924c4dc7bd53d88b8f630f9cda9b35f7f705c1a' '${client}'`,
    `--unit="ui-hotm-pub-20261026-d-client-\${GITHUB_RUN_ID}"`,
    '--property=MemorySwapMax=0',
    `${client} check`,
    `${client} complete`,
  ]) assert.ok(text.includes(fragment), `missing V4 durable publication binding: ${fragment}`);
  for (const mode of ['scope', 'final', 'budget']) {
    assert.ok(publisherText.includes(`${client} ${mode}`), `publisher missing V4 ${mode} client`);
  }
  if (publisherText) {
    const publisherSha = createHash('sha256').update(publisherText).digest('hex');
    assert.ok(text.includes(`'${publisherSha}' 'tools/ci/publish-ui-availability-client.sh'`),
      'workflow must pin exact publisher bytes');
  }
  for (const fragment of [
    "github.event_name == 'workflow_dispatch' && startsWith(github.ref, 'refs/tags/ui-availability-')",
    "github.repository == 'Fortemi/HotM'",
    "vars.HOTM_UI_AVAILABILITY_ACTOR != '' && github.actor == vars.HOTM_UI_AVAILABILITY_ACTOR",
    '[[ "$SOURCE_SHA_INPUT" =~ ^[0-9a-f]{40}$ ]]',
    '[[ "$(git cat-file -t "$TAG")" == tag ]]',
    'SOURCE_SHA="$(git rev-parse "${TAG}^{commit}")"',
    '[[ "$SOURCE_SHA" == "$SOURCE_SHA_INPUT" ]]',
    '[[ "$SOURCE_SHA" == "$(git rev-parse refs/remotes/origin/main)" ]]',
    '[[ "$TAG" == "ui-availability-${VERSION}-${SOURCE_SHA}" ]]',
    'tools/ci/verify-ui-availability-tag.sh "$TAG" "$SOURCE_SHA" "$VERSION"',
    '  ui-quality-gate:\n    needs: verify-release',
    '  publish-ui:\n    needs: [verify-release, ui-quality-gate]',
    'node scripts/ci/verify-container-release-policy.mjs',
    'node --test scripts/ci/test-verify-container-release-policy.mjs',
    'node --test scripts/ci/test-verify-ui-availability-policy.mjs',
    'python3 -m unittest tools/ci/test_check_ui_image_absence.py',
    'npm run typecheck',
    'npm run test:coverage -- --run --maxWorkers=1 --no-file-parallelism',
    'npm run test:realtime',
    'node ../scripts/ci/npm-audit-gate.mjs --audit-level high',
    'npm run build',
    'npx playwright test --config scripts/playwright-mocked-ci.config.cjs',
    '[[ "$(git rev-parse refs/remotes/origin/main)" == "$SOURCE_SHA" ]]',
    'node scripts/ci/verify-ui-availability-policy.mjs --ci-admission prior-main-ci.json "$SOURCE_SHA" "$MAIN_CI_RUN_ID"',
    'https://git.integrolabs.net/api/v1/repos/Fortemi/HotM/actions/runs/${MAIN_CI_RUN_ID}',
    "needs.verify-release.result == 'success' && needs.ui-quality-gate.result == 'success'",
    'vars.HOTM_UI_MULTIARCH_BUILDER',
    '--user --scope --expand-environment=no',
    'tools/ci/publish-ui-availability-client.sh',
    'tools/ci/check-ui-image-absence.py',
    'docker buildx inspect "$BUILDER" --bootstrap',
    '--platform linux/amd64,linux/arm64 --file docker/ui/Dockerfile',
    'UI registry absence check blocked',
    'ui-registry-absence.json',
    'cat ui-registry-absence.json',
    '--tag "$GHCR" --tag "$GITEA" --metadata-file ui-image-metadata.json --push .',
    'ci/vault-fetch.sh --spec ci/vault-fetch.registry.spec',
    'sort == ["amd64","arm64"]',
    '--header @/dev/fd/3',
    'hotm.ui-availability-publication.v1',
    'hotm-ui-availability-receipt.json',
    'cat hotm-ui-availability-receipt.json',
  ]) assert.ok((text + '\n' + publisherText).includes(fragment), `missing availability release control: ${fragment}`);
  assert.match(publisherText,
    /if ! \/usr\/bin\/python3 -I -S -B tools\/ci\/check-ui-image-absence\.py; then\s+unset GH_PUBLISH_TOKEN BUILD_REPO_TOKEN\s+echo 'UI registry absence check blocked; see ui-registry-absence\.json' >&2\s+exit 1\s+fi/,
    'registry absence failure must stop publication');
  assert.ok(publisherText.indexOf('tools/ci/check-ui-image-absence.py') < publisherText.indexOf('docker buildx build'),
    'authenticated absence must precede the only image push');
  assert.ok(!/existing-image\.txt|missing-image\.txt|grep -Eiq 'manifest unknown\|name unknown'/.test(publisherText),
    'CLI stderr must not authorize image tag absence');
  assert.equal(((text + '\n' + publisherText).match(/--push\s+\./g) ?? []).length, 1, 'exactly one UI publication command required');
  for (const match of text.matchAll(/uses:\s*([^\s]+)/g)) {
    assert.match(match[1], /^actions\/upload-artifact@[0-9a-f]{40}$/, 'only pinned receipt-upload action allowed');
  }
  return true;
}

export function checkPythonProvision(workflow, jobName) {
  assert.ok(['quality-gate', 'ui-quality-gate'].includes(jobName), 'known UI quality job required');
  const marker = `\n  ${jobName}:`;
  const start = workflow.indexOf(marker);
  assert.ok(start >= 0, `${jobName} missing`);
  const remainder = workflow.slice(start + marker.length);
  const nextJob = remainder.search(/\n  [A-Za-z0-9_-]+:/);
  const quality = nextJob < 0 ? remainder : remainder.slice(0, nextJob);
  assert.ok(quality.includes('runs-on: node-20'), 'UI quality runner changed');
  const provisionStart = quality.indexOf('      - name: Provision Python 3 for registry policy tests');
  const testCall = quality.indexOf('python3 -m unittest tools/ci/test_check_ui_image_absence.py');
  assert.ok(provisionStart >= 0 && testCall > provisionStart, 'Python must be provisioned before registry tests');
  const nextStep = quality.indexOf('\n      - name:', provisionStart + 1);
  assert.ok(nextStep > provisionStart && nextStep < testCall, 'Python provisioning must be a separate prior step');
  const provision = quality.slice(provisionStart, nextStep);
  for (const fragment of [
    'set -euo pipefail',
    'if ! command -v python3 >/dev/null 2>&1; then',
    'apt-get update -qq',
    'DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends python3',
    'python3 --version',
  ]) assert.ok(provision.includes(fragment), `missing Python runtime provision: ${fragment}`);
  return true;
}


export function checkUiDockerfile(text) {
  assert.match(text, /^FROM --platform=\$BUILDPLATFORM node:[^\s]+ AS builder$/m, 'static JS build must use the build platform');
  const runtime = text.split(/\nFROM [^\n]+ AS runtime\n/)[1];
  assert.ok(runtime && !/^RUN\s/m.test(runtime), 'runtime stage must not execute target-platform build commands');
  assert.ok(runtime.includes('COPY --chmod=755 docker/ui/entrypoint.sh'), 'entrypoint mode must be set without target-platform RUN');
  return true;
}

export function checkTagVerifier(text) {
  for (const fragment of [
    "FINGERPRINT='9292EFCBB0EA41BECEEFDAFA9C1B8CE0E0E09C33'",
    '[[ "$TAG" == "ui-availability-${PROFILE_VERSION}-${SOURCE_SHA}" ]]',
    '[[ "$(git cat-file -t "$TAG")" == tag ]]',
    '[[ "$(git rev-parse "${TAG}^{commit}")" == "$SOURCE_SHA" ]]',
    '[[ "$(git rev-parse HEAD)" == "$SOURCE_SHA" ]]',
    '[[ "$(git rev-parse refs/remotes/origin/main)" == "$SOURCE_SHA" ]]',
    'gpg --batch --import .gitea/keys/maintainers.asc',
    'git -c gpg.program="$GPG_BIN" verify-tag --raw "$TAG"',
    '[[ "$actual" == "$FINGERPRINT" ]]',
  ]) assert.ok(text.includes(fragment), `missing UI tag verification control: ${fragment}`);
  return true;
}

export function checkTagCutTool(text) {
  for (const fragment of [
    'node scripts/ci/verify-ui-availability-policy.mjs --ci-admission "$CI_RECEIPT" "$SOURCE_SHA" "$CI_RUN_ID"',
    '[[ "$(git rev-parse HEAD)" == "$SOURCE_SHA" ]]',
    '[[ "$(git rev-parse refs/remotes/origin/main)" == "$SOURCE_SHA" ]]',
    'TAG="ui-availability-${PROFILE_VERSION}-${SOURCE_SHA}"',
    '--header @/dev/fd/3',
    'https://git.integrolabs.net/api/v1/repos/Fortemi/HotM/actions/runs/${CI_RUN_ID}',
    'HOTM_GPG_PURPOSE=release HOTM_OPENBAO_APPROLE="$RELEASE_APPROLE"',
    'tag -s -u 9292EFCBB0EA41BECEEFDAFA9C1B8CE0E0E09C33 "$TAG"',
    'bash tools/ci/verify-ui-availability-tag.sh "$TAG" "$SOURCE_SHA" "$PROFILE_VERSION"',
  ]) assert.ok(text.includes(fragment), `missing UI tag-cut control: ${fragment}`);
  assert.ok(text.indexOf('--ci-admission') < text.indexOf('tag -s -u'), 'CI admission must precede release signing');
  assert.ok(!/git tag -[df]|git push|scripts\/bump_version/.test(text), 'tag cutting must not delete/force/push or change project versions');
  return true;
}

// Exact fields observed in Gitea Actions get-run responses. The caller fetches
// only the fixed authoritative endpoint; no arbitrary successful run qualifies.
export function checkCiAdmission(run, source, expectedId) {
  assert.match(source ?? '', /^[0-9a-f]{40}$/);
  assert.match(String(expectedId ?? ''), /^[1-9][0-9]*$/);
  assert.ok(Number.isSafeInteger(run.id) && run.id > 0);
  assert.equal(run.id, Number(expectedId), 'requested CI run ID must match response');
  assert.equal(run.path, 'ui-ci.yml@refs/heads/main', 'UI CI workflow on main required');
  assert.equal(run.event, 'push', 'push-to-main CI required');
  assert.equal(run.head_branch, 'main');
  assert.equal(run.head_sha, source, 'CI source must match release source');
  assert.equal(run.status, 'completed', 'completed main CI required');
  assert.equal(run.conclusion, 'success', 'successful main CI required');
  assert.equal(run.html_url, `https://git.integrolabs.net/Fortemi/HotM/actions/runs/${run.id}`);
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--ci-admission') {
    assert.equal(process.argv.length, 6, 'expected actual CI response, full source SHA and run ID');
    assert.match(process.argv[4], /^[0-9a-f]{40}$/);
    const raw = readFileSync(process.argv[3]);
    assert.ok(raw.length <= 65536, 'CI receipt exceeds size bound');
    checkCiAdmission(JSON.parse(raw), process.argv[4], process.argv[5]);
    process.exit(0);
  }
  const root = process.argv[2] ? resolve(process.argv[2]) : resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  checkAvailabilityWorkflow(readFileSync(resolve(root, '.gitea/workflows/publish-hotm-ui-availability.yml'), 'utf8'),
                            readFileSync(resolve(root, 'tools/ci/publish-ui-availability-client.sh'), 'utf8'));
  checkPythonProvision(readFileSync(resolve(root, '.gitea/workflows/ui-ci.yml'), 'utf8'), 'quality-gate');
  checkPythonProvision(readFileSync(resolve(root, '.gitea/workflows/publish-hotm-ui-availability.yml'), 'utf8'), 'ui-quality-gate');
  checkTagVerifier(readFileSync(resolve(root, 'tools/ci/verify-ui-availability-tag.sh'), 'utf8'));
  checkTagCutTool(readFileSync(resolve(root, 'tools/release/cut-ui-availability-tag.sh'), 'utf8'));
  checkUiDockerfile(readFileSync(resolve(root, 'docker/ui/Dockerfile'), 'utf8'));
  console.log('HotM UI availability release policy check passed');
}
