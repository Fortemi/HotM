#!/usr/bin/env bash
set -euo pipefail
/usr/bin/python3 -I -S -B /home/roctinam/dev/fortemi-suite/.aiwg/working/hotm-online-20261023/ui-independent-deploy-20261025/builder-draft/publication-proposal-v3/check-publication-client.py scope
export DOCKER_CONFIG="$(mktemp -d "${RUNNER_TEMP:-/dev/shm}/hotm-ui-registry.XXXXXX")"
finish_client() {
  result=$?
  trap - EXIT
  if [[ -f ui-registry-absence.json && ! -L ui-registry-absence.json ]]; then
    [[ "$(stat -c %s ui-registry-absence.json)" -le 4096 ]] && cat ui-registry-absence.json || result=1
  fi
  rm -rf "$DOCKER_CONFIG"
  UI_CLIENT_EXIT_STATUS="$result" /usr/bin/python3 -I -S -B /home/roctinam/dev/fortemi-suite/.aiwg/working/hotm-online-20261023/ui-independent-deploy-20261025/builder-draft/publication-proposal-v3/check-publication-client.py final || result=1
  exit "$result"
}
trap finish_client EXIT
printf '%s\n' "${GH_PUBLISH_TOKEN:?}" | docker login ghcr.io -u fortemi --password-stdin
printf '%s\n' "${BUILD_REPO_TOKEN:?}" | docker login git.integrolabs.net -u "$REGISTRY_ACTOR" --password-stdin
# The helper accepts absence only from each registry's authenticated 404
# plus a recognized distribution error code. Its JSON contains no credentials.
if ! /usr/bin/python3 -I -S -B tools/ci/check-ui-image-absence.py; then
  unset GH_PUBLISH_TOKEN BUILD_REPO_TOKEN
  echo 'UI registry absence check blocked; see ui-registry-absence.json' >&2
  exit 1
fi
unset GH_PUBLISH_TOKEN BUILD_REPO_TOKEN
GHCR="ghcr.io/fortemi/hotm-ui:${IMAGE_TAG}"
GITEA="git.integrolabs.net/fortemi/hotm-ui:${IMAGE_TAG}"
UI_BUILDER_BUDGET="$(/usr/bin/python3 -I -S -B /home/roctinam/dev/fortemi-suite/.aiwg/working/hotm-online-20261023/ui-independent-deploy-20261025/builder-draft/publication-proposal-v3/check-publication-client.py budget)"
[[ "$UI_BUILDER_BUDGET" =~ ^[1-9][0-9]*$ ]]
timeout --signal=TERM --kill-after=5s "${UI_BUILDER_BUDGET:?}s" docker buildx build --builder "$BUILDER" \
  --platform linux/amd64,linux/arm64 --file docker/ui/Dockerfile \
  --build-arg "GIT_SHA=${SOURCE_SHA}" --build-arg "VERSION=${VERSION}" \
  --build-arg "BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --tag "$GHCR" --tag "$GITEA" --metadata-file ui-image-metadata.json --push .
DIGEST="$(jq -er '."containerimage.digest" | select(test("^sha256:[0-9a-f]{64}$"))' ui-image-metadata.json)"
for entry in "ghcr $GHCR" "gitea $GITEA"; do
  read -r registry image <<< "$entry"
  docker buildx imagetools inspect "$image" --raw > "${registry}-index.json"
  jq -e '[.manifests[] | select(.platform.os == "linux" and (.platform.architecture == "amd64" or .platform.architecture == "arm64")) | .platform.architecture] | sort == ["amd64","arm64"]' "${registry}-index.json"
  jq -e 'all(.manifests[] | select(.platform.os == "linux" and (.platform.architecture == "amd64" or .platform.architecture == "arm64")); .digest | test("^sha256:[0-9a-f]{64}$"))' "${registry}-index.json"
  docker buildx imagetools inspect "$image" > "${registry}-descriptor.txt"
  OBSERVED_DIGEST="$(sed -n 's/^Digest:[[:space:]]*//p' "${registry}-descriptor.txt")"
  [[ "$OBSERVED_DIGEST" == "$DIGEST" ]]
done
jq -n --arg commit "$SOURCE_SHA" --arg version "$VERSION" --arg tag "$GITHUB_REF_NAME" \
  --arg mainCiRunId "$MAIN_CI_RUN_ID" --arg uiVersion "$UI_VERSION" --arg runId "$GITHUB_RUN_ID" --arg actor "$REGISTRY_ACTOR" --arg digest "$DIGEST" \
  --arg ghcr "$GHCR" --arg gitea "$GITEA" --slurpfile index ghcr-index.json \
  '{schemaVersion:"hotm.ui-availability-publication.v1",profile:"ui-availability",commit:$commit,version:$version,uiSourceVersion:$uiVersion,priorMainCiRunId:$mainCiRunId,releaseTag:$tag,runId:$runId,actor:$actor,ui:{tags:[$ghcr,$gitea],digest:$digest,platforms:[$index[0].manifests[] | select(.platform.os=="linux" and (.platform.architecture=="amd64" or .platform.architecture=="arm64")) | {os:.platform.os,architecture:.platform.architecture,digest:.digest}]},qualification:"UI CI and image build only; backend/native desktop/runtime acceptance is separate"}' > hotm-ui-availability-receipt.json
[[ "$(stat -c %s hotm-ui-availability-receipt.json)" -le 16384 ]]
cat hotm-ui-availability-receipt.json
