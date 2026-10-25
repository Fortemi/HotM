#!/usr/bin/env bash
# Verify only the named UI availability profile against the existing release key.
set -euo pipefail
[[ $# == 3 ]] || { echo 'Usage: verify-ui-availability-tag.sh TAG FULL_SOURCE_SHA PROFILE_VERSION' >&2; exit 2; }
TAG="$1"; SOURCE_SHA="$2"; PROFILE_VERSION="$3"
FINGERPRINT='9292EFCBB0EA41BECEEFDAFA9C1B8CE0E0E09C33'
[[ "$SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]]
[[ "$PROFILE_VERSION" =~ ^[0-9]{4}\.([1-9]|1[0-2])\.([0-9]|[1-9][0-9]*)$ ]]
[[ "$TAG" == "ui-availability-${PROFILE_VERSION}-${SOURCE_SHA}" ]]
[[ "$(git cat-file -t "$TAG")" == tag ]]
[[ "$(git rev-parse "${TAG}^{commit}")" == "$SOURCE_SHA" ]]
[[ "$(git rev-parse HEAD)" == "$SOURCE_SHA" ]]
[[ "$(git rev-parse refs/remotes/origin/main)" == "$SOURCE_SHA" ]]
VERIFY_HOME="$(mktemp -d "${RUNNER_TEMP:-/dev/shm}/hotm-ui-tag-verify.XXXXXX")"
chmod 700 "$VERIFY_HOME"
cleanup() {
  gpgconf --homedir "$VERIFY_HOME" --kill gpg-agent >/dev/null 2>&1 || true
  rm -rf "$VERIFY_HOME"
}
trap cleanup EXIT INT TERM
GNUPGHOME="$VERIFY_HOME" gpg --batch --import .gitea/keys/maintainers.asc >/dev/null 2>&1
GPG_BIN="$(command -v gpg)"
output="$(GNUPGHOME="$VERIFY_HOME" git -c gpg.program="$GPG_BIN" verify-tag --raw "$TAG" 2>&1)"
actual="$(printf '%s\n' "$output" | sed -n 's/^\[GNUPG:\] VALIDSIG \([A-F0-9]\{40\}\).*/\1/p')"
[[ "$actual" == "$FINGERPRINT" ]] || { echo 'FAIL: UI availability tag has wrong release authority' >&2; exit 1; }
printf 'Verified UI availability tag %s at %s with release authority %s\n' "$TAG" "$SOURCE_SHA" "$FINGERPRINT"
