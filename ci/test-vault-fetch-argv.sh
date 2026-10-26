#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HELPER="$ROOT/ci/vault-fetch.sh"
TEST_ROOT="$(mktemp -d)"
BIN="$TEST_ROOT/bin"
PRIVATE_TMP="$TEST_ROOT/private-tmp"
ENV_FILE="$TEST_ROOT/fetched.env"
ARGV_LOG="$TEST_ROOT/child-argv.bin"
CALL_LOG="$TEST_ROOT/calls.log"

cleanup() {
  rm -rf "$TEST_ROOT"
}
trap cleanup EXIT

mkdir -p "$BIN" "$PRIVATE_TMP"
: >"$ARGV_LOG"
: >"$CALL_LOG"
: >"$TEST_ROOT/ca.pem"
chmod 600 "$TEST_ROOT/ca.pem"

cat >"$BIN/jq" <<'MOCK_JQ'
#!/usr/bin/env bash
set -euo pipefail

record_argv() {
  printf 'jq\0' >>"$CHILD_ARGV_LOG"
  local argument
  for argument in "$@"; do
    case "$argument" in
      *"$VAULT_CI_ROLE_ID"*|*"$VAULT_CI_SECRET_ID"*|*"$MOCK_TOKEN"*)
        printf 'CANARY_ARGUMENT_DETECTED\0' >>"$CHILD_ARGV_LOG"
        return 97
        ;;
    esac
    printf '%s\0' "$argument" >>"$CHILD_ARGV_LOG"
  done
  printf '\0' >>"$CHILD_ARGV_LOG"
}

record_argv "$@"
if [[ "${1:-}" == '-n' ]]; then
  [[ "${2:-}" == '{role_id:env.VAULT_CI_ROLE_ID, secret_id:env.VAULT_CI_SECRET_ID}' ]]
  printf '{"role_id":"%s","secret_id":"%s"}\n' "$VAULT_CI_ROLE_ID" "$VAULT_CI_SECRET_ID"
elif [[ "${1:-}" == '-er' && "${2:-}" == '.auth.client_token' ]]; then
  response="$(cat)"
  [[ "$response" == *"\"client_token\":\"$MOCK_TOKEN\""* ]]
  printf '%s\n' "$MOCK_TOKEN"
elif [[ "${1:-}" == '-er' && "${2:-}" == '--arg' && "${3:-}" == 'field' && "${5:-}" == '.data.data[$field]' ]]; then
  field="$4"
  response="$(cat)"
  if [[ "$field" == 'value' && "$response" == *'"value":"FETCHED_TEST_VALUE"'* ]]; then
    printf '%s\n' 'FETCHED_TEST_VALUE'
  elif [[ "$field" == 'private_key' && "$response" == *'"private_key":"SYNTHETIC_KEY_MATERIAL"'* ]]; then
    printf '%s\n' 'SYNTHETIC_KEY_MATERIAL'
  else
    exit 31
  fi
else
  exit 32
fi
MOCK_JQ

cat >"$BIN/curl" <<'MOCK_CURL'
#!/usr/bin/env bash
set -euo pipefail

record_argv() {
  printf 'curl\0' >>"$CHILD_ARGV_LOG"
  local argument
  for argument in "$@"; do
    case "$argument" in
      *"$VAULT_CI_ROLE_ID"*|*"$VAULT_CI_SECRET_ID"*|*"$MOCK_TOKEN"*)
        printf 'CANARY_ARGUMENT_DETECTED\0' >>"$CHILD_ARGV_LOG"
        return 97
        ;;
    esac
    printf '%s\0' "$argument" >>"$CHILD_ARGV_LOG"
  done
  printf '\0' >>"$CHILD_ARGV_LOG"
}

record_argv "$@"
[[ "${1:-}" == '-q' ]] || exit 81
url=''
header_file=''
has_ca=0
has_insecure=0
while (($#)); do
  case "$1" in
    @/dev/fd/*) header_file="${1#@}" ;;
    --cacert)
      shift
      [[ "${1:-}" == "$VAULT_CACERT" ]] || exit 82
      has_ca=1
      ;;
    -k|--insecure) has_insecure=1 ;;
    https://*) url="$1" ;;
  esac
  shift
done
[[ "$has_ca" == 1 && "$has_insecure" == 0 && "$url" == https://vault.invalid/* ]] || exit 83

if [[ "$url" == */v1/auth/approle/login ]]; then
  [[ -z "$header_file" ]]
  request="$(cat)"
  [[ "$request" == *"\"role_id\":\"$VAULT_CI_ROLE_ID\""* && "$request" == *"\"secret_id\":\"$VAULT_CI_SECRET_ID\""* ]]
  printf '%s\n' login >>"$CALL_LOG"
  printf '{"auth":{"client_token":"%s"}}\n' "$MOCK_TOKEN"
elif [[ "$url" == */v1/auth/token/revoke-self ]]; then
  [[ -n "$header_file" ]]
  IFS= read -r supplied_header <"$header_file"
  [[ "$supplied_header" == "X-Vault-Token: $MOCK_TOKEN" ]]
  printf '%s\n' revoke >>"$CALL_LOG"
elif [[ "$url" == */v1/kv_internal/data/test/env || "$url" == */v1/kv_internal/data/test/keyfile ]]; then
  [[ -n "$header_file" ]]
  IFS= read -r supplied_header <"$header_file"
  [[ "$supplied_header" == "X-Vault-Token: $MOCK_TOKEN" ]]
  printf '%s\n' read >>"$CALL_LOG"
  if [[ "${MOCK_FAIL_READ:-0}" == 1 ]]; then
    exit 22
  fi
  printf '%s\n' '{"data":{"data":{"value":"FETCHED_TEST_VALUE","private_key":"SYNTHETIC_KEY_MATERIAL"}}}'
else
  exit 84
fi
MOCK_CURL

chmod 700 "$BIN/jq" "$BIN/curl"
export PATH="$BIN:/usr/bin:/bin"
export CHILD_ARGV_LOG="$ARGV_LOG" CALL_LOG
export VAULT_ADDR='https://vault.invalid'
export VAULT_CI_ROLE_ID='role-id-test-canary'
export VAULT_CI_SECRET_ID='secret-id-test-canary'
export MOCK_TOKEN='vault-token-test-canary'
export VAULT_CACERT="$TEST_ROOT/ca.pem"
export VAULT_SKIP_VERIFY=0
export RUNNER_TEMP="$PRIVATE_TMP"

cat >"$TEST_ROOT/success.spec" <<'SPEC'
env MOCK_VALUE kv_internal/test/env value
keyfile MOCK_KEYFILE kv_internal/test/keyfile private_key
SPEC

CI= GITHUB_ACTIONS= "$HELPER" --spec "$TEST_ROOT/success.spec" --env-file "$ENV_FILE" >/dev/null 2>&1
grep -Fxq login "$CALL_LOG"
[[ "$(grep -c '^read$' "$CALL_LOG")" -eq 2 ]]
grep -Fxq revoke "$CALL_LOG"
grep -Fq 'MOCK_VALUE<<__VAULT_MOCK_VALUE__' "$ENV_FILE"
grep -Fq 'FETCHED_TEST_VALUE' "$ENV_FILE"
keyfile="$(sed -n 's/^MOCK_KEYFILE=//p' "$ENV_FILE")"
[[ -n "$keyfile" && -f "$keyfile" && "$(stat -c '%a' "$keyfile")" == 600 ]]
IFS= read -r key_contents <"$keyfile"
[[ "$key_contents" == 'SYNTHETIC_KEY_MATERIAL' && "$(wc -l <"$keyfile")" -eq 1 ]]
if grep -aFq CANARY_ARGUMENT_DETECTED "$ARGV_LOG"; then
  echo 'vault-fetch passed a bootstrap secret or Vault token in child argv' >&2
  exit 1
fi
CI= GITHUB_ACTIONS= "$HELPER" --cleanup
[[ ! -e "$keyfile" && ! -e "$PRIVATE_TMP/vault-fetch-cleanup" ]]

: >"$CALL_LOG"
export MOCK_FAIL_READ=1
if CI= GITHUB_ACTIONS= "$HELPER" --spec "$TEST_ROOT/success.spec" --env-file "$TEST_ROOT/failure.env" >/dev/null 2>&1; then
  echo 'vault-fetch unexpectedly accepted a failed Vault read' >&2
  exit 1
fi
grep -Fxq login "$CALL_LOG"
grep -Fxq read "$CALL_LOG"
grep -Fxq revoke "$CALL_LOG"
if grep -aFq CANARY_ARGUMENT_DETECTED "$ARGV_LOG"; then
  echo 'vault-fetch passed a bootstrap secret or Vault token in child argv' >&2
  exit 1
fi

echo 'vault-fetch argv and compatibility checks passed'
