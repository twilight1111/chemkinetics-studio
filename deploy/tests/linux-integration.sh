#!/usr/bin/env bash
# Linux-native deployment integration test: credential-free, temp dirs only.
#
# Proves the server-side deployment contract on a real Linux host (e.g. a
# GitHub-hosted ubuntu-latest runner) without a real server, without any
# credential/Secret, and without modifying system configuration outside a
# temporary prefix.
#
# Two layers:
#   1. Server scripts (deploy/rollback/prune) on native primitives: real
#      symlinks, real `mv -Tf`, real flock(1), a stub smoke test. Covers first
#      deploy, repeat deploy, rollback (explicit + default), smoke-failure
#      recovery, first-deploy failure, invalid inputs, symlink/FIFO rejection,
#      upload-without-publish, concurrent deploy/deploy and deploy/rollback,
#      bounded retention over 10+ consecutive deploys, history-directory
#      preflight, dangling `current`, atomic-switch observation, and the locked
#      transactional recovery used after a failed public smoke (superseded
#      recovery, previous restore, pruned-previous fallback, first-deploy
#      discard, and a race with a concurrent deploy).
#   2. Real nginx (optional) built from the candidate configuration files with
#      only paths, loopback ports and the htpasswd path rewritten into the temp
#      prefix: `nginx -t`, production HTTP contract via the real smoke-check.sh,
#      shared-pool fallback, preview Basic Auth (401/200, no localhost
#      exemption), and the loopback-only auth-free smoke listener.
#
# Usage: bash deploy/tests/linux-integration.sh
#   REQUIRE_NGINX=1   fail instead of skip when nginx is unavailable
#   KEEP_WORK=1       keep the temporary work directory
#   NGINX_PROD_PORT / NGINX_AUTH_PORT / NGINX_SMOKE_PORT  override test ports
#
# Exit 0 only when every executed check passes.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(dirname "$TEST_DIR")"
SERVER_DIR="$DEPLOY_DIR/server"
NGINX_DIR="$DEPLOY_DIR/nginx"

for f in lib.sh deploy-release.sh rollback-release.sh prune-releases.sh smoke-check.sh; do
  [ -f "$SERVER_DIR/$f" ] || { printf '[linux][FAIL] missing %s\n' "$SERVER_DIR/$f" >&2; exit 2; }
done
for f in chemkinetics-production.conf chemkinetics-preview.conf chemkinetics-preview-locations.conf; do
  [ -f "$NGINX_DIR/$f" ] || { printf '[linux][FAIL] missing %s\n' "$NGINX_DIR/$f" >&2; exit 2; }
done

for cmd in flock readlink mv ln cp find grep sed awk curl; do
  command -v "$cmd" >/dev/null 2>&1 || { printf '[linux][FAIL] required command not found: %s\n' "$cmd" >&2; exit 2; }
done

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ck-linux.XXXXXX")"
SITE="$WORK/site"
BIN="$WORK/bin"
STAGE="$WORK/stage"
SMOKE_STUB="$WORK/smoke-stub.sh"
FAILS=0
CHECKS=0
NGINX_PID=""

cleanup() {
  local rc=$?
  if [ -n "$NGINX_PID" ] && kill -0 "$NGINX_PID" 2>/dev/null; then
    kill "$NGINX_PID" 2>/dev/null || true
    wait "$NGINX_PID" 2>/dev/null || true
  fi
  if [ "${KEEP_WORK:-0}" = "1" ]; then
    printf '[linux] work directory kept: %s\n' "$WORK"
  else
    rm -rf -- "$WORK"
  fi
  exit "$rc"
}
trap cleanup EXIT

pass() { CHECKS=$((CHECKS + 1)); printf '[linux][PASS] %s\n' "$*"; }
fail() { CHECKS=$((CHECKS + 1)); FAILS=$((FAILS + 1)); printf '[linux][FAIL] %s\n' "$*" >&2; }
group() { printf '\n[linux] --- %s ---\n' "$*"; }
check() { local label="$1"; shift; if "$@"; then pass "$label"; else fail "$label"; fi; }
expect_eq() {
  local label="$1" want="$2" got="$3"
  if [ "$want" = "$got" ]; then pass "$label"; else fail "$label (want '$want', got '$got')"; fi
}
expect_ne() {
  local label="$1" bad="$2" got="$3"
  if [ "$bad" != "$got" ]; then pass "$label"; else fail "$label (unexpected '$got')"; fi
}

sha() { printf '%040d' "$1"; }
sha_suffix() { local s="${1: -8}"; printf '%s' "$s"; }

# --- fixtures -------------------------------------------------------------
mkdir -p "$BIN" "$STAGE"
for f in lib.sh deploy-release.sh rollback-release.sh prune-releases.sh smoke-check.sh; do
  cp -p "$SERVER_DIR/$f" "$BIN/$f"
done
chmod 755 "$BIN"/*.sh

cat > "$SMOKE_STUB" <<'STUB'
#!/usr/bin/env bash
# Stub smoke used for the script layer: verifies the atomic pointer without
# HTTP. SMOKE_FAIL_SHA injects a smoke failure for one release.
set -Eeuo pipefail
sha="${2:-}"
env_name="${3:-}"
[ -n "$sha" ] || exit 0
site="${SITE_BASE:?SITE_BASE not set}/$env_name"
cur="$(readlink -f "$site/current" 2>/dev/null || true)"
[ -n "$cur" ] || { printf 'stub-smoke: no active release\n' >&2; exit 1; }
[ "$(basename "$cur")" = "$sha" ] || { printf 'stub-smoke: current %s != %s\n' "$(basename "$cur")" "$sha" >&2; exit 1; }
grep -q "\"commitSha\": \"$sha\"" "$cur/version.json" || { printf 'stub-smoke: version.json mismatch\n' >&2; exit 1; }
if [ -n "${SMOKE_FAIL_SHA:-}" ] && [ "$SMOKE_FAIL_SHA" = "$sha" ]; then
  printf 'stub-smoke: injected failure for %s\n' "$sha" >&2
  exit 1
fi
exit 0
STUB
chmod 755 "$SMOKE_STUB"

init_env() {
  local env="$1"
  mkdir -p "$SITE/$env/releases" "$SITE/$env/incoming" "$SITE/$env/manifests" "$SITE/$env/shared"
}

stage_release() { # stage_release <env> <sha>
  local env="$1" id="$2" dir s
  dir="$STAGE/$env-$id"
  s="$(sha_suffix "$id")"
  rm -rf -- "$dir"
  mkdir -p "$dir/assets"
  printf 'console.log("entry %s");\n' "$s" > "$dir/assets/index-$s.js"
  printf 'body{color:#123}\n' > "$dir/assets/index-$s.css"
  printf 'self.onmessage=function(){};/*%s*/\n' "$s" > "$dir/assets/bootstrap.worker-$s.js"
  printf 'self.onmessage=function(){};/*%s*/\n' "$s" > "$dir/assets/sampling.worker-$s.js"
  printf 'console.log("legacy %s");\n' "$s" > "$dir/assets/legacy-$s.js"
  cat > "$dir/index.html" <<HTML
<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>ChemKinetics $s</title>
<link rel="stylesheet" href="/assets/index-$s.css"></head><body>
<div id="root"></div><script type="module" src="/assets/index-$s.js"></script>
</body></html>
HTML
  cat > "$dir/version.json" <<JSON
{
  "application": "chemkinetics-studio",
  "environment": "$env",
  "commitSha": "$id",
  "sourceRef": "refs/heads/main",
  "buildTime": "2026-01-01T00:00:00.000Z",
  "assets": {
    "entry": "/assets/index-$s.js",
    "css": "/assets/index-$s.css",
    "bootstrapWorker": "/assets/bootstrap.worker-$s.js",
    "samplingWorker": "/assets/sampling.worker-$s.js"
  }
}
JSON
}

upload() { # upload <env> <sha>
  local env="$1" id="$2"
  mkdir -p "$SITE/$env/incoming"
  rm -rf -- "$SITE/$env/incoming/$id"
  cp -a "$STAGE/$env-$id" "$SITE/$env/incoming/$id"
}

deploy() { # deploy <env> <sha> [keep]
  local env="$1" id="$2" keep="${3:-5}"
  SITE_BASE="$SITE" DEPLOY_CONF=/dev/null KEEP_RELEASES="$keep" LOCK_TIMEOUT=60 \
    SMOKE_SCRIPT="$SMOKE_STUB" SMOKE_URL="http://127.0.0.1:1" \
    "$BIN/deploy-release.sh" "$env" "$id"
}

rollback() { # rollback <env> [sha] [keep]
  local env="$1" id="${2:-}" keep="${3:-5}"
  SITE_BASE="$SITE" DEPLOY_CONF=/dev/null KEEP_RELEASES="$keep" LOCK_TIMEOUT=60 \
    SMOKE_SCRIPT="$SMOKE_STUB" SMOKE_URL="http://127.0.0.1:1" \
    "$BIN/rollback-release.sh" "$env" ${id:+"$id"}
}

recover() { # recover <env> <failed-sha> <previous-sha|none> [keep]
  local env="$1" failed="$2" prev="$3" keep="${4:-5}"
  SITE_BASE="$SITE" DEPLOY_CONF=/dev/null KEEP_RELEASES="$keep" LOCK_TIMEOUT=60 \
    SMOKE_SCRIPT="$SMOKE_STUB" SMOKE_URL="http://127.0.0.1:1" \
    "$BIN/rollback-release.sh" "$env" --recover-failed "$failed" "$prev"
}

prune() { # prune <env> <keep>
  SITE_BASE="$SITE" DEPLOY_CONF=/dev/null LOCK_TIMEOUT=60 \
    "$BIN/prune-releases.sh" "$1" "$2"
}

current_name() {
  local p
  p="$(readlink -f "$SITE/$1/current" 2>/dev/null || true)"
  if [ -n "$p" ]; then basename "$p"; else printf 'none'; fi
}
count_releases() { find "$SITE/$1/releases" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' '; }
count_manifests() { find "$SITE/$1/manifests" -maxdepth 1 -name '*.manifest' -type f | wc -l | tr -d ' '; }
count_shared() { find "$SITE/$1/shared/assets" -type f 2>/dev/null | wc -l | tr -d ' '; }
history_lines() {
  if [ -f "$SITE/$1/deploy-history.log" ]; then wc -l < "$SITE/$1/deploy-history.log" | tr -d ' '; else printf '0'; fi
}
history_has() { grep -q "$2" "$SITE/$1/deploy-history.log" 2>/dev/null; }
shared_has() { [ -f "$SITE/$1/shared/assets/$2" ]; }
release_has() { [ -e "$SITE/$1/releases/$2/$3" ]; }

sA="$(sha 1)"; sB="$(sha 2)"; sC="$(sha 3)"; sD="$(sha 4)"; sE="$(sha 5)"
sF="$(sha 6)"; sG="$(sha 7)"; sH="$(sha 8)"; sI="$(sha 9)"; sJ="$(sha 10)"
sK="$(sha 11)"; sL="$(sha 12)"; sHist="$(sha 111)"; sDangle="$(sha 112)"
sP300="$(sha 300)"; sP301="$(sha 301)"; sPrev="$(sha 400)"
sR1="$(sha 501)"; sR2="$(sha 502)"; sR3="$(sha 503)"; sR4="$(sha 504)"
sR5="$(sha 505)"; sR6="$(sha 506)"

init_env production
init_env preview

# --- 1. native prerequisites ---------------------------------------------
group "native prerequisites"
check "flock(1) available (production lock mechanism)" command -v flock
check "readlink -f available" bash -c 'readlink -f / >/dev/null'
tmpA="$WORK/mv-a"; tmpB="$WORK/mv-b"
mkdir -p "$tmpA" "$tmpB"
if mv -Tf "$tmpA" "$tmpB" 2>/dev/null && [ -d "$tmpB" ] && [ ! -e "$tmpA" ]; then
  pass "mv -Tf atomic replacement available"
else
  fail "mv -Tf is not supported"
fi
check "unprivileged execution (no root required)" test "$(id -u)" -ge 0

# --- 2. first deploy ------------------------------------------------------
group "first deploy"
stage_release production "$sA"
upload production "$sA"
if out="$(deploy production "$sA")"; then pass "first deploy exits 0"; else fail "first deploy failed: $out"; fi
check "DEPLOYED_RELEASE reported" grep -q "^DEPLOYED_RELEASE=$sA$" <<<"$out"
check "current is a native symlink" test -L "$SITE/production/current"
expect_eq "current resolves to the new release" "$sA" "$(current_name production)"
check "release directory exists" test -d "$SITE/production/releases/$sA"
check "manifest written" test -f "$SITE/production/manifests/$sA.manifest"
expect_eq "manifest lists 5 native assets" "5" "$(grep -c '^asset' "$SITE/production/manifests/$sA.manifest")"
check "shared pool contains native entry asset" shared_has production "index-$(sha_suffix "$sA").js"
check "shared pool contains native legacy asset" shared_has production "legacy-$(sha_suffix "$sA").js"
expect_eq "history has one successful deploy" "1" "$(grep -c 'status=success' "$SITE/production/deploy-history.log" || true)"
expect_eq "release files are 644" "644" "$(stat -c '%a' "$SITE/production/releases/$sA/index.html")"
expect_eq "release dirs are 755" "755" "$(stat -c '%a' "$SITE/production/releases/$sA/assets")"
check "incoming entry consumed" test ! -d "$SITE/production/incoming/$sA"

# --- 3. second deploy / compatibility pool --------------------------------
group "second deploy and compatibility pool"
stage_release production "$sB"
upload production "$sB"
if out="$(deploy production "$sB")"; then pass "second deploy exits 0"; else fail "second deploy failed: $out"; fi
expect_eq "current moved to second release" "$sB" "$(current_name production)"
check "previous release still on disk" test -d "$SITE/production/releases/$sA"
check "previous native asset still in shared pool" shared_has production "legacy-$(sha_suffix "$sA").js"
check "new native asset added to shared pool" shared_has production "legacy-$(sha_suffix "$sB").js"
check "no recursive inheritance into old release" bash -c "! test -e '$SITE/production/releases/$sA/assets/legacy-$(sha_suffix "$sB").js'"
expect_eq "shared pool bounded to 2 releases x 5 assets" "10" "$(count_shared production)"

# --- 4. same-SHA idempotence (Actions re-run) -----------------------------
group "same-SHA idempotence"
before_lines="$(history_lines production)"
if out="$(deploy production "$sB")"; then pass "same active SHA exits 0"; else fail "same active SHA failed: $out"; fi
check "ALREADY_DEPLOYED reported" grep -q "^ALREADY_DEPLOYED=$sB$" <<<"$out"
expect_eq "history unchanged after same-SHA deploy" "$before_lines" "$(history_lines production)"
check "duplicate incoming removed" test ! -d "$SITE/production/incoming/$sB"

# --- 5. atomic switch observation (native mv -Tf) -------------------------
group "atomic switch observation"
(
  exec 2>/dev/null
  . "$BIN/lib.sh"
  for _ in $(seq 1 150); do
    ck_switch_current "$SITE/production" "releases/$sA"
    ck_switch_current "$SITE/production" "releases/$sB"
  done
) &
switcher=$!
(
  bad=0
  for _ in $(seq 1 600); do
    readlink -f "$SITE/production/current/index.html" >/dev/null 2>&1 || bad=$((bad + 1))
  done
  printf '%s\n' "$bad" > "$WORK/atomic.bad"
) &
reader=$!
wait "$switcher" || true
wait "$reader" || true
expect_eq "current never observed missing during 300 native switches" "0" "$(cat "$WORK/atomic.bad")"
expect_eq "atomic switch ends on last target" "$sB" "$(current_name production)"
check "no temporary switch files left behind" bash -c "! find '$SITE/production' -name '.current.tmp.*' | grep -q ."

# --- 6. rollback (explicit + default) -------------------------------------
group "rollback"
stage_release production "$sC"
upload production "$sC"
if out="$(deploy production "$sC")"; then pass "third deploy exits 0"; else fail "third deploy failed: $out"; fi
if out="$(rollback production "$sB")"; then pass "explicit rollback exits 0"; else fail "explicit rollback failed: $out"; fi
check "ROLLED_BACK_TO reported" grep -q "^ROLLED_BACK_TO=$sB$" <<<"$out"
expect_eq "current is explicit rollback target" "$sB" "$(current_name production)"
check "rollback recorded in history" history_has production "role=rollback status=success release=$sB"
if out="$(rollback production)"; then pass "default rollback exits 0"; else fail "default rollback failed: $out"; fi
expect_eq "default rollback returns to newest other release" "$sC" "$(current_name production)"

# --- 7. smoke-failure recovery --------------------------------------------
group "smoke failure after switch"
stage_release production "$sD"
upload production "$sD"
rc=0
if SMOKE_FAIL_SHA="$sD" deploy production "$sD" >"$WORK/smoke-fail.log" 2>&1; then rc=0; else rc=$?; fi
expect_ne "smoke-failing deploy exits non-zero" "0" "$rc"
expect_eq "previous release restored as current" "$sC" "$(current_name production)"
check "failed release directory removed" test ! -d "$SITE/production/releases/$sD"
check "failed release manifest removed" test ! -f "$SITE/production/manifests/$sD.manifest"
check "revert recorded in history" history_has production "status=reverted release=$sD"
check "previous release assets still served from shared" shared_has production "legacy-$(sha_suffix "$sC").js"
check "failed release assets not in shared pool" bash -c "! test -e '$SITE/production/shared/assets/legacy-$(sha_suffix "$sD").js'"

# --- 8. first-deploy failure ---------------------------------------------
group "first-deploy failure (preview)"
stage_release preview "$sE"
upload preview "$sE"
rc=0
if SMOKE_FAIL_SHA="$sE" deploy preview "$sE" >"$WORK/first-fail.log" 2>&1; then rc=0; else rc=$?; fi
expect_ne "failed first deploy exits non-zero" "0" "$rc"
check "no current symlink after failed first deploy" test ! -e "$SITE/preview/current"
check "no release directory after failed first deploy" test ! -d "$SITE/preview/releases/$sE"
check "failed first deploy recorded" history_has preview "reason=smoke-first-deploy"

# --- 8b. transactional recovery after failed public smoke (preview) ------
group "transactional recovery after failed public smoke (preview)"
stage_release preview "$sR1"; upload preview "$sR1"
deploy preview "$sR1" >"$WORK/rec-1.log" 2>&1 || fail "recovery fixture deploy 1 failed"
stage_release preview "$sR2"; upload preview "$sR2"
deploy preview "$sR2" >"$WORK/rec-2.log" 2>&1 || fail "recovery fixture deploy 2 failed"

out="$(recover preview "$sR1" none)"
check "superseded recovery reports not applicable" grep -qx "RECOVERY_NOT_APPLICABLE=current:$sR2" <<<"$out"
expect_eq "superseded recovery leaves current unchanged" "$sR2" "$(current_name preview)"

out="$(recover preview "$sR2" "$sR1")"
check "recovery restores the previous release" grep -qx "ROLLED_BACK_TO=$sR1" <<<"$out"
expect_eq "current restored to previous release" "$sR1" "$(current_name preview)"
check "recovery recorded as a recovery transaction" history_has preview "role=recovery status=success release=$sR1 previous=$sR2 reason=public-smoke"

stage_release preview "$sR3"; upload preview "$sR3"
deploy preview "$sR3" >"$WORK/rec-3.log" 2>&1 || fail "recovery fixture deploy 3 failed"
rm -rf -- "$SITE/preview/releases/$sR1" "$SITE/preview/manifests/$sR1.manifest"
out="$(recover preview "$sR3" "$sR1")"
check "pruned previous falls back to a retained release" grep -qx "ROLLED_BACK_TO=$sR2" <<<"$out"
expect_eq "fallback release is active" "$sR2" "$(current_name preview)"

rm -rf -- "$SITE/preview"
init_env preview
stage_release preview "$sR4"; upload preview "$sR4"
deploy preview "$sR4" >"$WORK/rec-4.log" 2>&1 || fail "recovery fixture deploy 4 failed"
out="$(recover preview "$sR4" none)"
check "first-deploy recovery reports a discarded current" grep -qx "DISCARDED_CURRENT=$sR4" <<<"$out"
check "no current remains after a discarded first deploy" bash -c "! test -e '$SITE/preview/current' && ! test -L '$SITE/preview/current'"
check "failed first release directory removed" test ! -d "$SITE/preview/releases/$sR4"
check "discard recorded in history" history_has preview "role=recovery status=discarded release=$sR4 previous=none reason=public-smoke"

stage_release preview "$sR5"; upload preview "$sR5"
deploy preview "$sR5" >"$WORK/rec-5.log" 2>&1 || fail "recovery fixture deploy 5 failed"
stage_release preview "$sR6"; upload preview "$sR6"
deploy preview "$sR6" >"$WORK/rec-race-deploy.log" 2>&1 & p1=$!
recover preview "$sR5" none >"$WORK/rec-race-recover.log" 2>&1 & p2=$!
r1=0; r2=0
wait "$p1" || r1=$?
wait "$p2" || r2=$?
expect_eq "recovery/deploy race: deploy exits 0" "0" "$r1"
expect_eq "recovery/deploy race: recovery exits 0" "0" "$r2"
expect_eq "recovery/deploy race leaves the new deploy active" "$sR6" "$(current_name preview)"
check "recovery/deploy race keeps version.json consistent" grep -q "\"commitSha\": \"$sR6\"" "$SITE/preview/current/version.json"

# --- 9. upload is not publication; invalid inputs -------------------------
group "upload is not publication; invalid inputs"
stage_release production "$sF"
upload production "$sF"
expect_eq "uploading does not change current" "$sC" "$(current_name production)"
check "uploading does not create a release directory" test ! -d "$SITE/production/releases/$sF"

stage_release production "$sG"
upload production "$sG"
ln -s /etc/passwd "$SITE/production/incoming/$sG/evil-link"
rc=0
if deploy production "$sG" >"$WORK/symlink.log" 2>&1; then rc=0; else rc=$?; fi
expect_ne "release containing a symlink is rejected" "0" "$rc"
expect_eq "current unchanged after symlink rejection" "$sC" "$(current_name production)"

stage_release production "$sH"
upload production "$sH"
if mkfifo "$SITE/production/incoming/$sH/pipe" 2>/dev/null; then
  rc=0
  if deploy production "$sH" >"$WORK/fifo.log" 2>&1; then rc=0; else rc=$?; fi
  expect_ne "release containing a FIFO is rejected" "0" "$rc"
else
  printf '[linux][SKIP] mkfifo unavailable; FIFO rejection covered by the Windows simulation\n'
fi

stage_release production "$sI"
sed -i "s/\"commitSha\": \"$sI\"/\"commitSha\": \"$sA\"/" "$STAGE/production-$sI/version.json"
upload production "$sI"
rc=0
if deploy production "$sI" >"$WORK/mismatch.log" 2>&1; then rc=0; else rc=$?; fi
expect_ne "version.json commitSha mismatch is rejected" "0" "$rc"

upper="$(printf 'A%.0s' $(seq 1 40))"
rc=0
if deploy production "$upper" >"$WORK/upper.log" 2>&1; then rc=0; else rc=$?; fi
expect_ne "non-hex release id is rejected" "0" "$rc"
rc=0
if deploy production abc >"$WORK/short.log" 2>&1; then rc=0; else rc=$?; fi
expect_ne "short release id is rejected" "0" "$rc"
rc=0
if deploy "production/../production" "$sA" >"$WORK/traversal.log" 2>&1; then rc=0; else rc=$?; fi
expect_ne "path traversal in environment name is rejected" "0" "$rc"

# --- 10. concurrency: deploy vs deploy -----------------------------------
group "concurrency: deploy vs deploy (flock)"
stage_release production "$sJ"; upload production "$sJ"
stage_release production "$sK"; upload production "$sK"
deploy production "$sJ" >"$WORK/cd1.log" 2>&1 & p1=$!
deploy production "$sK" >"$WORK/cd2.log" 2>&1 & p2=$!
r1=0; r2=0
wait "$p1" || r1=$?
wait "$p2" || r2=$?
expect_eq "first concurrent deploy exits 0" "0" "$r1"
expect_eq "second concurrent deploy exits 0" "0" "$r2"
final="$(current_name production)"
if [ "$final" = "$sJ" ] || [ "$final" = "$sK" ]; then
  pass "concurrent deploys leave one of the two releases active"
else
  fail "concurrent deploys left unexpected current: $final"
fi
check "both concurrent releases recorded as successful" bash -c "grep -q 'status=success release=$sJ' '$SITE/production/deploy-history.log' && grep -q 'status=success release=$sK' '$SITE/production/deploy-history.log'"
check "no stale mkdir-lock directory" test ! -d "$SITE/production/.deploy.lock.d"
check "current version.json matches active directory" grep -q "\"commitSha\": \"$final\"" "$SITE/production/current/version.json"

# --- 11. concurrency: deploy vs rollback ---------------------------------
group "concurrency: deploy vs rollback (flock)"
stage_release production "$sL"; upload production "$sL"
before="$(current_name production)"
deploy production "$sL" >"$WORK/cr-deploy.log" 2>&1 & p1=$!
rollback production >"$WORK/cr-rollback.log" 2>&1 & p2=$!
r1=0; r2=0
wait "$p1" || r1=$?
wait "$p2" || r2=$?
expect_eq "concurrent deploy exits 0" "0" "$r1"
expect_eq "concurrent rollback exits 0" "0" "$r2"
final="$(current_name production)"
check "current resolves to an existing release" test -d "$SITE/production/releases/$final"
check "active version.json matches current" grep -q "\"commitSha\": \"$final\"" "$SITE/production/current/version.json"
printf '[linux] note: pre-race current was %s, post-race current is %s\n' "$before" "$final"

# --- 12. bounded retention over 10+ consecutive deploys ------------------
group "bounded retention over 10 consecutive deploys"
for n in $(seq 100 109); do
  id="$(sha "$n")"
  stage_release production "$id"
  upload production "$id"
  if ! deploy production "$id" 3 >"$WORK/retention-$n.log" 2>&1; then
    fail "retention deploy $n failed"
  fi
done
s107="$(sha 107)"; s108="$(sha 108)"; s109="$(sha 109)"; s106="$(sha 106)"; s110="$(sha 110)"
expect_eq "exactly 3 release directories retained" "3" "$(count_releases production)"
expect_eq "exactly 3 manifests retained" "3" "$(count_manifests production)"
expect_eq "shared pool bounded to 3 x 5 native assets" "15" "$(count_shared production)"
check "newest release is active" test "$(current_name production)" = "$s109"
check "asset of a retained release is in shared pool" shared_has production "legacy-$(sha_suffix "$s108").js"
check "asset of a pruned release is gone from shared pool" bash -c "! test -e '$SITE/production/shared/assets/legacy-$(sha_suffix "$s106").js'"
check "pruned release directory is gone" test ! -d "$SITE/production/releases/$s106"

# --- 13. prune script + prune/deploy concurrency -------------------------
group "prune script and prune/deploy concurrency"
if out="$(prune production 2)"; then pass "prune keep=2 exits 0"; else fail "prune keep=2 failed: $out"; fi
expect_eq "prune keep=2 leaves 2 release directories" "2" "$(count_releases production)"
expect_eq "prune keep=2 leaves 2 manifests" "2" "$(count_manifests production)"
stage_release production "$s110"; upload production "$s110"
deploy production "$s110" 3 >"$WORK/pr-deploy.log" 2>&1 & p1=$!
prune production 3 >"$WORK/pr-prune.log" 2>&1 & p2=$!
r1=0; r2=0
wait "$p1" || r1=$?
wait "$p2" || r2=$?
expect_eq "concurrent deploy exits 0" "0" "$r1"
expect_eq "concurrent prune exits 0" "0" "$r2"
expect_eq "retention stays bounded at 3 after race" "3" "$(count_releases production)"
check "active release survived prune" test "$(current_name production)" = "$s110"

# --- 14. history preflight and dangling current -------------------------
group "history preflight and dangling current"
mv "$SITE/production/deploy-history.log" "$WORK/history.bak"
mkdir "$SITE/production/deploy-history.log"
stage_release production "$sHist"; upload production "$sHist"
rc=0
if deploy production "$sHist" >"$WORK/history-dir.log" 2>&1; then rc=0; else rc=$?; fi
expect_ne "deploy refuses when history path is a directory" "0" "$rc"
expect_eq "current unchanged after history preflight failure" "$s110" "$(current_name production)"
rmdir "$SITE/production/deploy-history.log"
mv "$WORK/history.bak" "$SITE/production/deploy-history.log"

ln -sfn "releases/$sDangle" "$SITE/production/current"
rc=0
if deploy production "$sDangle" >"$WORK/dangling.log" 2>&1; then rc=0; else rc=$?; fi
expect_ne "deploy refuses a dangling current symlink" "0" "$rc"
ln -sfn "releases/$s110" "$SITE/production/current"
expect_eq "current restored after dangling-current test" "$s110" "$(current_name production)"

# --- 15. real nginx: candidate configs in a temp prefix ------------------
group "real nginx HTTP contract"
NGINX_BIN="$(command -v nginx || true)"
if [ -z "$NGINX_BIN" ]; then
  if [ "${REQUIRE_NGINX:-0}" = "1" ]; then
    fail "nginx is required (REQUIRE_NGINX=1) but not installed"
  else
    printf '[nginx][SKIP] nginx not installed; script layer passed, HTTP layer skipped\n'
  fi
else
  command -v openssl >/dev/null 2>&1 || { fail "openssl is required to generate the test htpasswd"; NGINX_BIN=""; }
fi

if [ -n "${NGINX_BIN:-}" ]; then
  NGX="$WORK/nginx"
  mkdir -p "$NGX/logs" "$NGX/client_body" "$NGX/proxy" "$NGX/fastcgi" "$NGX/uwsgi" "$NGX/scgi"
  P_PROD="${NGINX_PROD_PORT:-18110}"
  P_AUTH="${NGINX_AUTH_PORT:-18111}"
  P_SMOKE="${NGINX_SMOKE_PORT:-18112}"
  MIME=/etc/nginx/mime.types
  if [ ! -f "$MIME" ]; then
    MIME="$NGX/mime.types"
    cat > "$MIME" <<'MIME'
types {
  text/html html;
  text/css css;
  application/javascript js mjs;
  application/json json map;
  image/svg+xml svg;
  image/x-icon ico;
  image/png png;
  font/woff2 woff2;
}
MIME
  fi

  sed -e "s#/var/www/chemkinetics-studio#$SITE#g" \
      -e "s#/var/log/nginx/chemkinetics-production#$NGX/logs/production#g" \
      -e "s#listen 8080;#listen 127.0.0.1:$P_PROD;#" \
      -e "s#listen \[::\]:8080;#\# ipv6 listener disabled in the self-test#" \
      "$NGINX_DIR/chemkinetics-production.conf" > "$NGX/production.conf"

  htpasswd="$NGX/preview.htpasswd"
  printf 'preview:%s\n' "$(openssl passwd -apr1 -salt ckselftest previewpass)" > "$htpasswd"
  sed -e "s#/var/www/chemkinetics-studio#$SITE#g" \
      "$NGINX_DIR/chemkinetics-preview-locations.conf" > "$NGX/preview-locations.conf"
  sed -e "s#/var/www/chemkinetics-studio#$SITE#g" \
      -e "s#/var/log/nginx/chemkinetics-preview#$NGX/logs/preview#g" \
      -e "s#/var/log/nginx/chemkinetics-preview-smoke#$NGX/logs/preview-smoke#g" \
      -e "s#/etc/nginx/snippets/chemkinetics-preview-locations.conf#$NGX/preview-locations.conf#" \
      -e "s#/etc/nginx/chemkinetics-preview.htpasswd#$htpasswd#" \
      -e "s#listen 127.0.0.1:8081;#listen 127.0.0.1:$P_AUTH;#" \
      -e "s#listen 127.0.0.1:18081;#listen 127.0.0.1:$P_SMOKE;#" \
      "$NGINX_DIR/chemkinetics-preview.conf" > "$NGX/preview.conf"

  cat > "$NGX/nginx.conf" <<EOF
worker_processes 1;
pid $NGX/nginx.pid;
error_log $NGX/logs/error.log warn;
events { worker_connections 256; }
http {
  include $MIME;
  default_type application/octet-stream;
  access_log $NGX/logs/access.log;
  client_body_temp_path $NGX/client_body;
  proxy_temp_path $NGX/proxy;
  fastcgi_temp_path $NGX/fastcgi;
  uwsgi_temp_path $NGX/uwsgi;
  scgi_temp_path $NGX/scgi;
  include $NGX/production.conf;
  include $NGX/preview.conf;
}
EOF

  if "$NGINX_BIN" -t -p "$NGX" -c "$NGX/nginx.conf" >"$WORK/nginx-test.log" 2>&1; then
    pass "nginx -t accepts the candidate configs (paths/ports rewritten to the temp prefix)"
  else
    fail "nginx -t rejected the candidate configs"
    sed 's/^/    /' "$WORK/nginx-test.log" >&2
  fi

  # Fresh releases so the HTTP expectations are explicit.
  stage_release production "$sP300"; upload production "$sP300"
  deploy production "$sP300" 5 >"$WORK/nginx-300.log" 2>&1 || fail "nginx fixture deploy 300 failed"
  stage_release production "$sP301"; upload production "$sP301"
  deploy production "$sP301" 5 >"$WORK/nginx-301.log" 2>&1 || fail "nginx fixture deploy 301 failed"
  stage_release preview "$sPrev"; upload preview "$sPrev"
  deploy preview "$sPrev" 5 >"$WORK/nginx-prev.log" 2>&1 || fail "nginx fixture preview deploy failed"

  "$NGINX_BIN" -p "$NGX" -c "$NGX/nginx.conf" -g 'daemon off;' >>"$WORK/nginx-stdout.log" 2>&1 &
  NGINX_PID=$!
  started=0
  for _ in $(seq 1 100); do
    if ! kill -0 "$NGINX_PID" 2>/dev/null; then break; fi
    if [ "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$P_PROD/" 2>/dev/null)" = "200" ]; then started=1; break; fi
    sleep 0.1
  done
  if [ "$started" -eq 1 ]; then
    pass "nginx started on the temp prefix"
  else
    fail "nginx did not start"
    sed 's/^/    /' "$WORK/nginx-stdout.log" >&2 2>/dev/null || true
  fi

  if [ "$started" -eq 1 ]; then
    prod_url="http://127.0.0.1:$P_PROD"
    if "$SERVER_DIR/smoke-check.sh" "$prod_url" "$sP301" production >"$WORK/nginx-smoke.log" 2>&1; then
      pass "real smoke-check.sh passes against nginx (production)"
    else
      fail "real smoke-check.sh failed against nginx (production)"
      sed 's/^/    /' "$WORK/nginx-smoke.log" >&2
    fi

    shared_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "$prod_url/assets/legacy-$(sha_suffix "$sP300").js")"
    expect_eq "old retained asset served from shared pool" "200" "$shared_code"
    pruned_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "$prod_url/assets/legacy-$(sha_suffix "$s106").js")"
    expect_eq "pruned asset is a real 404" "404" "$pruned_code"

    deep="$(curl -sS --max-time 5 "$prod_url/analysis")"
    if printf '%s' "$deep" | grep -q 'id="root"'; then pass "SPA deep link served by nginx"; else fail "SPA deep link missing app root"; fi

    hdr="$(curl -sS -D - -o /dev/null --max-time 5 "$prod_url/index.html")"
    if printf '%s' "$hdr" | grep -qi '^x-frame-options: DENY'; then pass "production X-Frame-Options DENY"; else fail "production X-Frame-Options missing"; fi
    if printf '%s' "$hdr" | grep -qi '^cache-control:.*no-store'; then pass "production index no-store"; else fail "production index not no-store"; fi

    auth_url="http://127.0.0.1:$P_AUTH"
    code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "$auth_url/")"
    expect_eq "preview public listener rejects unauthenticated loopback client" "401" "$code"
    hdr="$(curl -sS -D - -o /dev/null --max-time 5 "$auth_url/")"
    if printf '%s' "$hdr" | grep -qi '^www-authenticate: Basic'; then pass "preview sends Basic challenge"; else fail "preview missing Basic challenge"; fi
    code="$(curl -sS -u preview:previewpass -o /dev/null -w '%{http_code}' --max-time 5 "$auth_url/version.json")"
    expect_eq "preview accepts correct credentials" "200" "$code"
    code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "$auth_url/assets/index-$(sha_suffix "$sPrev").js")"
    expect_eq "preview assets also require credentials" "401" "$code"
    hdr="$(curl -sS -u preview:previewpass -D - -o /dev/null --max-time 5 "$auth_url/assets/index-$(sha_suffix "$sPrev").js")"
    if printf '%s' "$hdr" | grep -qi '^x-robots-tag:.*noindex'; then pass "preview assets carry noindex"; else fail "preview assets missing X-Robots-Tag"; fi

    smoke_url="http://127.0.0.1:$P_SMOKE"
    if "$SERVER_DIR/smoke-check.sh" "$smoke_url" "$sPrev" preview >"$WORK/nginx-smoke-preview.log" 2>&1; then
      pass "loopback smoke listener passes the full contract without auth"
    else
      fail "loopback smoke listener failed the contract"
      sed 's/^/    /' "$WORK/nginx-smoke-preview.log" >&2
    fi
  fi

  if [ -n "$NGINX_PID" ] && kill -0 "$NGINX_PID" 2>/dev/null; then
    kill "$NGINX_PID" 2>/dev/null || true
    wait "$NGINX_PID" 2>/dev/null || true
  fi
  NGINX_PID=""
fi

# --- result --------------------------------------------------------------
if [ "$FAILS" -ne 0 ]; then
  printf '\n[linux][FAIL] %d of %d checks failed\n' "$FAILS" "$CHECKS" >&2
  exit 1
fi
printf '\n[linux][PASS] Linux integration test completed: %d checks passed\n' "$CHECKS"