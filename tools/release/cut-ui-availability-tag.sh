#!/usr/bin/env bash
# Create only a UI availability tag. Stable desktop/bundle release tools are unchanged.
set -euo pipefail
[[ $# -ge 4 ]] || {
  echo 'Usage: cut-ui-availability-tag.sh PROFILE_VERSION FULL_SOURCE_SHA MAIN_CI_RUN_ID NEW_CI_RESPONSE_JSON [-m MESSAGE]' >&2
  exit 2
}
PROFILE_VERSION="$1"; SOURCE_SHA="$2"; CI_RUN_ID="$3"; CI_RECEIPT="$4"; shift 4
MESSAGE=""
if [[ $# != 0 ]]; then
  [[ $# == 2 && "$1" == -m ]] || { echo 'FAIL: unsupported arguments' >&2; exit 2; }
  MESSAGE="$2"
fi
[[ "$PROFILE_VERSION" =~ ^[0-9]{4}\.([1-9]|1[0-2])\.([0-9]|[1-9][0-9]*)$ ]]
[[ "$SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]]
[[ "$CI_RUN_ID" =~ ^[1-9][0-9]*$ ]]
[[ "$CI_RECEIPT" == /* && ! -e "$CI_RECEIPT" && ! -L "$CI_RECEIPT" ]]
CI_PARENT="$(dirname "$CI_RECEIPT")"
[[ ! -L "$CI_PARENT" && "$(realpath "$CI_PARENT")" == "$CI_PARENT" ]]
[[ "$(stat -c %u "$CI_PARENT")" == "$(id -u)" && "$(stat -c %a "$CI_PARENT")" == 700 ]]
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
[[ "$CI_RECEIPT" != "$ROOT"/* ]] || { echo 'FAIL: CI response must be preserved outside the clean source checkout' >&2; exit 1; }
[[ -z "$(git status --porcelain)" ]] || { echo 'FAIL: clean committed source required' >&2; exit 1; }
git fetch --quiet --no-tags origin 'refs/heads/main:refs/remotes/origin/main'
[[ "$(git rev-parse HEAD)" == "$SOURCE_SHA" ]]
[[ "$(git rev-parse refs/remotes/origin/main)" == "$SOURCE_SHA" ]]
# Read a real exact-source main CI run from the authoritative fixed endpoint.
# This token is supplied only at execution through the existing approved custody.
umask 077
export -n GITEA_TOKEN
(set -o noclobber; : > "$CI_RECEIPT")
curl -q --fail --silent --show-error --proto '=https' --noproxy '*' \
  --connect-timeout 10 --max-time 30 --max-filesize 65536 \
  --header @/dev/fd/3 \
  --output "$CI_RECEIPT" \
  "https://git.integrolabs.net/api/v1/repos/Fortemi/HotM/actions/runs/${CI_RUN_ID}" \
  3<<< "Authorization: token ${GITEA_TOKEN:?approved Gitea read token required}"
unset GITEA_TOKEN
node scripts/ci/verify-ui-availability-policy.mjs --ci-admission "$CI_RECEIPT" "$SOURCE_SHA" "$CI_RUN_ID"
node scripts/ci/verify-ui-availability-policy.mjs
node - <<'NODE'
const fs = require('node:fs');
const ui = JSON.parse(fs.readFileSync('ui/package.json'));
const lock = JSON.parse(fs.readFileSync('ui/package-lock.json'));
if (ui.version !== lock.version || ui.version !== lock.packages?.['']?.version) {
  throw new Error('UI manifest/lock versions differ');
}
NODE
TAG="ui-availability-${PROFILE_VERSION}-${SOURCE_SHA}"
if git show-ref --verify --quiet "refs/tags/$TAG"; then
  echo 'FAIL: immutable UI availability tag already exists locally' >&2; exit 1
fi
REMOTE_TAG="$(git ls-remote --refs origin "refs/tags/$TAG")"
[[ -z "$REMOTE_TAG" ]] || {
  echo 'FAIL: immutable UI availability tag already exists remotely' >&2; exit 1
}
RELEASE_APPROLE="${HOTM_RELEASE_APPROLE:-ci-hotm}"
[[ -n "$MESSAGE" ]] || MESSAGE="HotM UI availability ${PROFILE_VERSION}; source ${SOURCE_SHA}; UI-only profile; main CI ${CI_RUN_ID}"
HOTM_GPG_PURPOSE=release HOTM_OPENBAO_APPROLE="$RELEASE_APPROLE" \
  git -c gpg.program="$ROOT/tools/git/gpg-from-openbao.sh" \
  tag -s -u 9292EFCBB0EA41BECEEFDAFA9C1B8CE0E0E09C33 "$TAG" -m "$MESSAGE"
# Keep a failed created tag for inspection; never delete/move an existing tag.
bash tools/ci/verify-ui-availability-tag.sh "$TAG" "$SOURCE_SHA" "$PROFILE_VERSION"
printf 'Created and verified %s. Push only this exact tag, then manually dispatch the UI availability workflow on it.\n' "$TAG"
