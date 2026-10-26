#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { availabilityIdentity, checkAvailabilityWorkflow, checkPythonProvision, checkTagVerifier, checkCiAdmission, checkTagCutTool, checkUiDockerfile } from './verify-ui-availability-policy.mjs';

const source = 'a'.repeat(40);
const release = { source, version: '2026.10.1', ref: `refs/tags/ui-availability-2026.10.1-${source}`,
  actor: 'release-operator', allowedActor: 'release-operator', repository: 'Fortemi/HotM', server: 'https://git.integrolabs.net' };
const workflow = readFileSync(new URL('../../.gitea/workflows/publish-hotm-ui-availability.yml', import.meta.url), 'utf8');
const uiCi = readFileSync(new URL('../../.gitea/workflows/ui-ci.yml', import.meta.url), 'utf8');
const publisher = readFileSync(new URL('../../tools/ci/publish-ui-availability-client.sh', import.meta.url), 'utf8');

test('availability identity binds the signed release namespace, CalVer and full source SHA', () => {
  assert.equal(availabilityIdentity(release).imageTag, release.ref.slice('refs/tags/'.length));
});
for (const [name, override] of [
  ['ordinary branch', { ref: 'refs/heads/main' }],
  ['ordinary stable tag', { ref: 'refs/tags/v2026.9.6' }],
  ['tag from a different source', { ref: `refs/tags/ui-availability-2026.10.1-${'b'.repeat(40)}` }],
  ['abbreviated source', { source: source.slice(0, 12) }],
  ['invalid month', { version: '2026.13.0' }],
  ['leading-zero patch', { version: '2026.9.06' }],
  ['unconfigured actor', { allowedActor: '' }],
  ['different actor', { actor: 'other-user' }],
  ['mirror repository', { repository: 'other/HotM' }],
  ['mirror server', { server: 'https://github.com' }],
]) test(`reject ${name}`, () => assert.throws(() => availabilityIdentity({ ...release, ...override })));

test('actual availability workflow retains all publication controls', () => assert.equal(checkAvailabilityWorkflow(workflow, publisher), true));
for (const [name, text, job] of [
  ['main UI CI', uiCi, 'quality-gate'],
  ['release UI quality gate', workflow, 'ui-quality-gate'],
]) {
  test(`${name} provisions Python before focused registry tests`, () => assert.equal(checkPythonProvision(text, job), true));
  test(`${name} rejects missing Python install`, () => assert.throws(() => checkPythonProvision(
    text.replace('DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends python3', ':'), job)));
  test(`${name} rejects provisioning after the registry tests`, () => assert.throws(() => checkPythonProvision(
    text.replace('      - name: Provision Python 3 for registry policy tests', '      - name: Delayed Python provision')
        .replace('python3 -m unittest tools/ci/test_check_ui_image_absence.py',
                 'python3 -m unittest tools/ci/test_check_ui_image_absence.py\n      - name: Provision Python 3 for registry policy tests'), job)));
}
for (const [name, oldText, replacement] of [
  ['branch trigger', '  workflow_dispatch:', '  push:\n    branches: [main]\n  workflow_dispatch:'],
  ['unsigned release', 'tools/ci/verify-ui-availability-tag.sh "$TAG" "$SOURCE_SHA" "$VERSION"', ':'],
  ['publish without UI CI', 'needs: [verify-release, ui-quality-gate]', 'needs: verify-release'],
  ['single-architecture build', '--platform linux/amd64,linux/arm64', '--platform linux/amd64'],
  ['stale main at publish', '[[ "$(git rev-parse refs/remotes/origin/main)" == "$SOURCE_SHA" ]]', ':'],
  ['mutable alias', '--tag "$GHCR" --tag "$GITEA"', '--tag hotm-ui:latest --tag "$GHCR" --tag "$GITEA"'],
  ['bundle publication', '--file docker/ui/Dockerfile', '--file docker/bundle/Dockerfile'],
  ['ignored gate failure', '  ui-quality-gate:\n', '  ui-quality-gate:\n    continue-on-error: true\n'],
  ['removed ordinary policy', 'node scripts/ci/verify-container-release-policy.mjs', ':'],
  ['removed registry absence test', 'python3 -m unittest tools/ci/test_check_ui_image_absence.py', ':'],
  ['removed absence gate', 'if ! /usr/bin/python3 -I -S -B tools/ci/check-ui-image-absence.py; then', 'if ! true; then'],
  ['removed absence diagnostic log', 'cat ui-registry-absence.json', ':'],
  ['removed final publication receipt log', 'cat hotm-ui-availability-receipt.json', ':'],
  ['V3 builder configuration', 'publication-proposal-v4/evidence/serve/docker-config/buildx', 'publication-proposal-v3/evidence/serve/docker-config/buildx'],
  ['V3 client scope', 'ui-hotm-pub-20261026-d-client-${GITHUB_RUN_ID}', 'ui-hotm-pub-20261026-c-client-${GITHUB_RUN_ID}'],
  ['removed client swap cap', '--property=MemorySwapMax=0', '--property=MemorySwapMax=max'],
  ['unreviewed V4 client', 'e00d39ecbc11cb319e848fbaf924c4dc7bd53d88b8f630f9cda9b35f7f705c1a', '0'.repeat(64)],
]) test(`workflow rejects ${name}`, () => {
  const inWorkflow = workflow.includes(oldText);
  assert.ok(inWorkflow || publisher.includes(oldText), `missing mutation target: ${oldText}`);
  assert.throws(() => checkAvailabilityWorkflow(inWorkflow ? workflow.replace(oldText, replacement) : workflow,
                                               inWorkflow ? publisher : publisher.replace(oldText, replacement)));
});

test('publisher cannot call a previous publication client', () => {
  assert.throws(() => checkAvailabilityWorkflow(workflow,
    publisher.replaceAll('publication-proposal-v4/check-publication-client.py',
      'publication-proposal-v3/check-publication-client.py')));
});

test('workflow rejects a publisher whose bytes no longer match its pinned hash', () => {
  assert.throws(() => checkAvailabilityWorkflow(workflow, publisher + '\n# unreviewed change\n'),
    /pin exact publisher bytes/);
});

test('publisher cannot restore CLI stderr as proof of absence', () => {
  assert.throws(() => checkAvailabilityWorkflow(workflow, publisher + '\nmissing-image.txt\n'));
});

const tagVerifier = readFileSync(new URL('../../tools/ci/verify-ui-availability-tag.sh', import.meta.url), 'utf8');
test('actual verifier requires the release authority and exact annotated tag/head/main', () => assert.equal(checkTagVerifier(tagVerifier), true));
for (const [name, oldText, replacement] of [
  ['wrong release key', '9292EFCBB0EA41BECEEFDAFA9C1B8CE0E0E09C33', '0'.repeat(40)],
  ['missing tag namespace', '[[ "$TAG" == "ui-availability-${PROFILE_VERSION}-${SOURCE_SHA}" ]]', ':'],
  ['wrong head allowed', '[[ "$(git rev-parse HEAD)" == "$SOURCE_SHA" ]]', ':'],
  ['stale main allowed', '[[ "$(git rev-parse refs/remotes/origin/main)" == "$SOURCE_SHA" ]]', ':'],
]) test(`tag verifier rejects ${name}`, () => {
  assert.ok(tagVerifier.includes(oldText));
  assert.throws(() => checkTagVerifier(tagVerifier.replace(oldText, replacement)));
});
// Synthetic positive fixture only. Run 123 and source aaaa are not CI evidence.
const ciAdmission = { id: 123, path: 'ui-ci.yml@refs/heads/main', event: 'push',
  head_branch: 'main', head_sha: source, status: 'completed', conclusion: 'success',
  html_url: 'https://git.integrolabs.net/Fortemi/HotM/actions/runs/123' };
test('exact-source synthetic successful UI CI response shape is accepted', () => assert.equal(checkCiAdmission(ciAdmission, source, 123), true));
for (const [name, override] of [
  ['missing CI status', { status: undefined }],
  ['red CI', { conclusion: 'failure' }],
  ['wrong CI source', { head_sha: 'b'.repeat(40) }],
  ['branch CI from develop', { head_branch: 'develop' }],
  ['uncompleted CI', { status: 'running' }],
  ['different run ID', { id: 124 }],
  ['tag event instead of main CI', { event: 'create' }],
  ['mirror server response URL', { html_url: 'https://github.com/Fortemi/HotM/actions/runs/123' }],
]) test(`CI admission rejects ${name}`, () => assert.throws(() => checkCiAdmission({ ...ciAdmission, ...override }, source, 123)));
const observedNonUi = JSON.parse(readFileSync(new URL('./fixtures/gitea-non-ui-run-90677.json', import.meta.url), 'utf8'));
test('observed successful release-mirror run 90677 must not authorize UI release', () => {
  assert.throws(() => checkCiAdmission(observedNonUi, observedNonUi.head_sha, 90677), /UI CI workflow/);
});
test('observed schedule event still cannot qualify after changing only its workflow path', () => {
  assert.throws(() => checkCiAdmission({ ...observedNonUi, path: 'ui-ci.yml@refs/heads/main' }, observedNonUi.head_sha, 90677), /push-to-main CI/);
});

const tagCutTool = readFileSync(new URL('../../tools/release/cut-ui-availability-tag.sh', import.meta.url), 'utf8');
test('tag cutter enforces CI admission before release signing', () => assert.equal(checkTagCutTool(tagCutTool), true));
test('tag cutter without CI guard is rejected', () => {
  const control = 'node scripts/ci/verify-ui-availability-policy.mjs --ci-admission "$CI_RECEIPT" "$SOURCE_SHA" "$CI_RUN_ID"';
  assert.ok(tagCutTool.includes(control));
  assert.throws(() => checkTagCutTool(tagCutTool.replace(control, ':')));
});

const uiDockerfile = readFileSync(new URL('../../docker/ui/Dockerfile', import.meta.url), 'utf8');
test('static UI image builds assets on BUILDPLATFORM without target-platform runtime RUN', () => assert.equal(checkUiDockerfile(uiDockerfile), true));
test('target-platform Node build cannot silently replace BUILDPLATFORM', () => {
  assert.throws(() => checkUiDockerfile(uiDockerfile.replace('FROM --platform=$BUILDPLATFORM node:', 'FROM node:')));
});
test('target-platform runtime shell execution is rejected', () => {
  assert.throws(() => checkUiDockerfile(uiDockerfile + '\nRUN chmod +x /docker-entrypoint.d/40-env-config.sh\n'));
});
test('CI credential in a curl argument is rejected', () => {
  assert.throws(() => checkAvailabilityWorkflow(workflow.replace('--header @/dev/fd/3', '--header "Authorization: token value"'), publisher));
});

test('publisher must execute inside an explicit owned scope', () => {
  assert.throws(() => checkAvailabilityWorkflow(workflow.replace('--user --scope --expand-environment=no', '--user'), publisher));
});

test('publisher credential in process arguments is rejected', () => {
  assert.throws(() => checkAvailabilityWorkflow(workflow, publisher + '\ncurl --header "Authorization: token synthetic" https://example.invalid\n'));
});
