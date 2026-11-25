#!/usr/bin/env bash
# HTTP contract smoke test for one ChemKinetics Studio environment.
# Usage: smoke-check.sh <base-url> [expected-commit-sha] [expected-environment]
# Optional auth for externally protected preview: SMOKE_AUTH_USER / SMOKE_AUTH_PASS
# Exit code 0 = all checks passed.
set -Eeuo pipefail

BASE_URL="${1:-}"
EXPECTED_SHA="${2:-}"
EXPECTED_ENV="${3:-}"

if [ -z "$BASE_URL" ]; then
  printf 'usage: %s <base-url> [expected-commit-sha] [expected-environment]\n' "$(basename "$0")" >&2
  exit 2
fi
BASE_URL="${BASE_URL%/}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf -- "$TMP_DIR"' EXIT

FAILS=0
pass() { printf '[smoke][PASS] %s\n' "$*"; }
fail() { printf '[smoke][FAIL] %s\n' "$*" >&2; FAILS=$((FAILS + 1)); }

CURL=(curl --silent --show-error --max-time 15)
if [ -n "${SMOKE_AUTH_USER:-}" ]; then
  CURL+=(--user "${SMOKE_AUTH_USER}:${SMOKE_AUTH_PASS:-}")
fi

# fetch <url> <tag>: sets HTTP_CODE, writes headers to $TMP_DIR/<tag>.hdr and body to $TMP_DIR/<tag>.body
fetch() {
  local url="$1" tag="$2"
  HTTP_CODE="$("${CURL[@]}" --dump-header "$TMP_DIR/$tag.hdr" --output "$TMP_DIR/$tag.body" --write-out '%{http_code}' "$url")" || HTTP_CODE=000
}

header_has() { # header_has <tag> <regex matching "name: value">
  grep -Eiq "^$2" "$TMP_DIR/$1.hdr" 2>/dev/null
}

# --- version.json ---------------------------------------------------------
fetch "$BASE_URL/version.json" version
if [ "$HTTP_CODE" = "200" ]; then
  pass "GET /version.json -> 200"
else
  fail "GET /version.json -> $HTTP_CODE (expected 200)"
fi

if grep -q '"application"[[:space:]]*:[[:space:]]*"chemkinetics-studio"' "$TMP_DIR/version.body" 2>/dev/null; then
  pass "version.json application field"
else
  fail "version.json application field missing or wrong"
fi

if [ -n "$EXPECTED_SHA" ]; then
  if grep -q "\"commitSha\"[[:space:]]*:[[:space:]]*\"$EXPECTED_SHA\"" "$TMP_DIR/version.body" 2>/dev/null; then
    pass "version.json commitSha == $EXPECTED_SHA"
  else
    fail "version.json commitSha != $EXPECTED_SHA"
  fi
fi

if [ -n "$EXPECTED_ENV" ]; then
  if grep -q "\"environment\"[[:space:]]*:[[:space:]]*\"$EXPECTED_ENV\"" "$TMP_DIR/version.body" 2>/dev/null; then
    pass "version.json environment == $EXPECTED_ENV"
  else
    fail "version.json environment != $EXPECTED_ENV"
  fi
fi

if header_has version 'cache-control:.*no-store'; then
  pass "version.json Cache-Control no-store"
else
  fail "version.json Cache-Control is not no-store"
fi

# --- SPA routes -----------------------------------------------------------
for route in / /analysis /comparison /design; do
  tag="route$(printf '%s' "$route" | tr -c 'a-z0-9' '_')"
  fetch "$BASE_URL$route" "$tag"
  if [ "$HTTP_CODE" = "200" ] && grep -q 'id="root"' "$TMP_DIR/$tag.body" 2>/dev/null; then
    pass "GET $route -> 200 with app root"
  else
    fail "GET $route -> $HTTP_CODE / app root missing"
  fi
done

fetch "$BASE_URL/" home
if header_has home 'cache-control:.*no-store'; then
  pass "index.html Cache-Control no-store"
else
  fail "index.html Cache-Control is not no-store"
fi

# --- hashed assets referenced by version.json -----------------------------
asset_value() {
  sed -n "s/^[[:space:]]*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$TMP_DIR/version.body" | head -n 1
}

ENTRY="$(asset_value entry)"
CSS="$(asset_value css)"
BOOTSTRAP_WORKER="$(asset_value bootstrapWorker)"
SAMPLING_WORKER="$(asset_value samplingWorker)"

check_asset() { # check_asset <path> <expected-mime-regex> <label>
  local asset="$1" mime_re="$2" label="$3"
  if [ -z "$asset" ]; then
    fail "version.json missing $label path"
    return
  fi
  local tag="asset_$label"
  fetch "$BASE_URL$asset" "$tag"
  if [ "$HTTP_CODE" = "200" ]; then
    pass "$label $asset -> 200"
  else
    fail "$label $asset -> $HTTP_CODE"
    return
  fi
  if header_has "$tag" "content-type:.*$mime_re"; then
    pass "$label content-type matches $mime_re"
  else
    fail "$label content-type does not match $mime_re"
  fi
  if header_has "$tag" 'cache-control:.*immutable'; then
    pass "$label Cache-Control immutable"
  else
    fail "$label Cache-Control is not immutable"
  fi
}

check_asset "$ENTRY" 'javascript' entry
check_asset "$CSS" 'text/css' css
check_asset "$BOOTSTRAP_WORKER" 'javascript' bootstrapWorker
check_asset "$SAMPLING_WORKER" 'javascript' samplingWorker

# --- missing asset must be a real 404, never the SPA document -------------
MISSING="/assets/smoke-missing-$$.js"
fetch "$BASE_URL$MISSING" missing
if [ "$HTTP_CODE" = "404" ] && ! grep -q 'id="root"' "$TMP_DIR/missing.body" 2>/dev/null; then
  pass "missing asset -> 404 without SPA fallback"
else
  fail "missing asset -> $HTTP_CODE (expected 404, no SPA fallback)"
fi

# --- result ---------------------------------------------------------------
if [ "$FAILS" -ne 0 ]; then
  printf '[smoke][FAIL] %d check(s) failed for %s\n' "$FAILS" "$BASE_URL" >&2
  exit 1
fi

printf '[smoke][PASS] all checks passed for %s' "$BASE_URL"
[ -n "$EXPECTED_ENV" ] && printf ' env=%s' "$EXPECTED_ENV"
[ -n "$EXPECTED_SHA" ] && printf ' release=%s' "$EXPECTED_SHA"
printf '\n'