#!/usr/bin/env bash
# Activate a pre-uploaded ChemKinetics Studio release.
# The CI deploy job uploads dist/ to <site-base>/<env>/incoming/<sha>/ and then
# invokes this script. This script is installed root-owned; it runs as the
# deploy user and only touches its own environment directory.
#
# Usage: deploy-release.sh <production|preview> <40-hex-commit-sha>
#
# Environment overrides (normally supplied by /etc/chemkinetics-studio/deploy.conf):
#   SITE_BASE, KEEP_RELEASES, LOCK_TIMEOUT
#   SMOKE_URL_PRODUCTION, SMOKE_URL_PREVIEW, SMOKE_AUTH_USER, SMOKE_AUTH_PASS
#
# Publication semantics: uploading to incoming/ is not publication. Only a
# successful smoke check after the atomic `current` switch publishes a release.
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SMOKE_SCRIPT="${SMOKE_SCRIPT:-$SCRIPT_DIR/smoke-check.sh}"
# shellcheck source=lib.sh
. "$SCRIPT_DIR/lib.sh"

DEPLOY_CONF="${DEPLOY_CONF:-/etc/chemkinetics-studio/deploy.conf}"
if [ -r "$DEPLOY_CONF" ]; then
  # shellcheck disable=SC1090
  . "$DEPLOY_CONF"
fi

SITE_BASE="${SITE_BASE:-/var/www/chemkinetics-studio}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
LOCK_TIMEOUT="${LOCK_TIMEOUT:-600}"

CK_TAG=deploy
ENV_NAME="${1:-}"
RELEASE_ID="${2:-}"

case "$ENV_NAME" in
  production) SMOKE_URL="${SMOKE_URL_PRODUCTION:-http://127.0.0.1:8080}" ;;
  preview)    SMOKE_URL="${SMOKE_URL_PREVIEW:-http://127.0.0.1:18081}" ;;
  *) ck_die "environment must be 'production' or 'preview'" ;;
esac

[[ "$RELEASE_ID" =~ ^[0-9a-f]{40}$ ]] || ck_die "release id must be a 40-character lowercase hex commit sha"
{ [[ "$KEEP_RELEASES" =~ ^[0-9]+$ ]] && [ "$KEEP_RELEASES" -ge 1 ]; } || ck_die "KEEP_RELEASES must be an integer >= 1"
[[ "$LOCK_TIMEOUT" =~ ^[0-9]+$ ]] || ck_die "LOCK_TIMEOUT must be an integer number of seconds"

ENV_DIR="$SITE_BASE/$ENV_NAME"
INCOMING_DIR="$ENV_DIR/incoming/$RELEASE_ID"
RELEASES_DIR="$ENV_DIR/releases"
RELEASE_DIR="$RELEASES_DIR/$RELEASE_ID"
CURRENT_LINK="$ENV_DIR/current"
HISTORY="$ENV_DIR/deploy-history.log"
MANIFEST_DIR="$ENV_DIR/manifests"
MANIFEST="$MANIFEST_DIR/$RELEASE_ID.manifest"

RELEASE_PREPARED=0
REUSE_EXISTING=0
DEPLOY_DONE=0
PREV_DIR=""
PREV_NAME="none"

cleanup() {
  local rc=$?
  if [ "$DEPLOY_DONE" -eq 0 ] && [ "$RELEASE_PREPARED" -eq 1 ] && [ "$REUSE_EXISTING" -eq 0 ] && [ -d "$RELEASE_DIR" ]; then
    if [ "$(ck_active_name "$ENV_DIR")" = "$RELEASE_ID" ]; then
      ck_fail "cleanup left $RELEASE_ID in place because it is still active; manual recovery required"
    else
      ck_log "removing unpublished failed release $RELEASE_ID"
      rm -rf -- "$RELEASE_DIR" || true
      rm -f -- "$MANIFEST" || true
      ck_prune_shared "$ENV_DIR" "$KEEP_RELEASES" || true
    fi
  fi
  ck_lock_release || true
  exit "$rc"
}
trap cleanup EXIT

revert_to_previous() { # revert_to_previous <reason>
  local reason="$1"
  if [ -n "$PREV_DIR" ]; then
    ck_log "reverting current to $PREV_NAME ($reason)"
    ck_switch_current "$ENV_DIR" "releases/$PREV_NAME" || ck_die "could not restore $PREV_NAME after $reason; manual intervention required"
    ck_append_history "$HISTORY" "role=deploy status=reverted release=$RELEASE_ID previous=$PREV_NAME reason=$reason" \
      || ck_fail "could not record revert in history"
    if "$SMOKE_SCRIPT" "$SMOKE_URL" "$PREV_NAME" "$ENV_NAME"; then
      ck_log "previous release $PREV_NAME restored and verified"
    else
      ck_fail "previous release $PREV_NAME also failed smoke after revert; manual intervention required"
    fi
    ck_die "deploy of $RELEASE_ID failed ($reason); previous release $PREV_NAME restored"
  fi
  rm -f -- "$CURRENT_LINK"
  ck_append_history "$HISTORY" "role=deploy status=failed release=$RELEASE_ID previous=none reason=$reason-first-deploy" \
    || ck_fail "could not record failed first deploy in history"
  ck_die "first deployment $RELEASE_ID failed ($reason); no release has been published"
}

validate_release() { # validate_release <dir>
  local dir="$1" bad asset key value
  [ -f "$dir/index.html" ] || ck_die "release has no index.html: $dir"
  [ -f "$dir/version.json" ] || ck_die "release has no version.json: $dir"
  bad="$(find "$dir" \( -type l -o \( ! -type f ! -type d \) \) -print -quit)"
  [ -z "$bad" ] || ck_die "release contains a symlink or special file: $bad"
  grep -Eq "\"commitSha\"[[:space:]]*:[[:space:]]*\"$RELEASE_ID\"" "$dir/version.json" \
    || ck_die "version.json commitSha does not match release id $RELEASE_ID"
  grep -Eq "\"environment\"[[:space:]]*:[[:space:]]*\"$ENV_NAME\"" "$dir/version.json" \
    || ck_die "version.json environment does not match $ENV_NAME"
  while IFS= read -r asset; do
    [ -n "$asset" ] || continue
    case "$asset" in *..*) ck_die "asset path traversal in index.html: $asset" ;; esac
    [ -f "$dir$asset" ] || ck_die "index.html references missing asset: $asset"
  done < <(grep -oE '/assets/[A-Za-z0-9][A-Za-z0-9._-]*' "$dir/index.html" | sort -u)
  for key in entry css bootstrapWorker samplingWorker; do
    value="$(sed -n "s/^[[:space:]]*\"$key\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$dir/version.json" | head -n 1)"
    [ -n "$value" ] || ck_die "version.json is missing assets.$key"
    case "$value" in /assets/*) ;; *) ck_die "version.json assets.$key must start with /assets/: $value" ;; esac
    case "$value" in *..*) ck_die "version.json assets.$key contains '..': $value" ;; esac
    [ -f "$dir$value" ] || ck_die "version.json assets.$key file not found: $value"
  done
}

[ -d "$ENV_DIR" ] || ck_die "environment directory not found: $ENV_DIR (run init-server.sh first)"
ck_assert_env_owner "$ENV_DIR" "$ENV_NAME"
mkdir -p "$RELEASES_DIR" "$ENV_DIR/incoming" "$MANIFEST_DIR" "$ENV_DIR/shared"

ck_lock_acquire "$ENV_DIR" "$LOCK_TIMEOUT" || ck_die "could not acquire the $ENV_NAME deployment lock within ${LOCK_TIMEOUT}s"

# History must accept appends before we mutate anything (history write failure
# after activation would otherwise leave an unrecorded publish).
[ ! -d "$HISTORY" ] || ck_die "deploy history path is a directory: $HISTORY"
: >> "$HISTORY" 2>/dev/null || ck_die "deploy history is not writable: $HISTORY"

if [ -e "$CURRENT_LINK" ] || [ -L "$CURRENT_LINK" ]; then
  PREV_DIR="$(readlink -f "$CURRENT_LINK" 2>/dev/null || true)"
  { [ -n "$PREV_DIR" ] && [ -d "$PREV_DIR" ]; } \
    || ck_die "current symlink is broken: $CURRENT_LINK (manual intervention required)"
  PREV_NAME="$(basename "$PREV_DIR")"
  [[ "$PREV_NAME" =~ ^[0-9a-f]{40}$ ]] || ck_die "active release is not a commit-sha directory: $PREV_NAME"
  [ "$(dirname "$PREV_DIR")" = "$(readlink -f "$RELEASES_DIR")" ] \
    || ck_die "current points outside $RELEASES_DIR"
fi

# Same-SHA semantics (also covers Actions re-runs):
#   active + successful        -> ALREADY_DEPLOYED, nothing changes
#   successful but inactive    -> re-activate the existing immutable release
#   leftover without success   -> discard and redeploy from incoming/
#   active but unsuccessful    -> refuse (never overwrite a live release)
release_exists=0
[ -d "$RELEASE_DIR" ] && release_exists=1
successful=0
ck_release_success "$HISTORY" "$RELEASE_ID" && successful=1
active="$(ck_active_name "$ENV_DIR")"

if [ "$release_exists" -eq 1 ] && [ "$successful" -eq 1 ]; then
  if [ "$active" = "$RELEASE_ID" ]; then
    rm -rf -- "$INCOMING_DIR"
    DEPLOY_DONE=1
    ck_log "release $RELEASE_ID is already active"
    printf 'ALREADY_DEPLOYED=%s\n' "$RELEASE_ID"
    exit 0
  fi
  ck_log "release $RELEASE_ID has a successful record; re-activating existing directory"
  REUSE_EXISTING=1
  RELEASE_PREPARED=1
  rm -rf -- "$INCOMING_DIR"
elif [ "$release_exists" -eq 1 ]; then
  [ "$active" = "$RELEASE_ID" ] && ck_die "active release $RELEASE_ID has no success record; refusing to overwrite it"
  ck_log "discarding leftover unpublished release directory $RELEASE_ID"
  rm -rf -- "$RELEASE_DIR"
  rm -f -- "$MANIFEST"
fi

if [ "$REUSE_EXISTING" -eq 0 ]; then
  [ -d "$INCOMING_DIR" ] || ck_die "incoming directory not found: $INCOMING_DIR"
  [ ! -L "$INCOMING_DIR" ] || ck_die "incoming path is a symlink: $INCOMING_DIR"
  validate_release "$INCOMING_DIR"
  find "$INCOMING_DIR" -type d -exec chmod 755 {} +
  find "$INCOMING_DIR" -type f -exec chmod 644 {} +
  mv "$INCOMING_DIR" "$RELEASE_DIR"
  RELEASE_PREPARED=1
  ck_log "staged release $RELEASE_ID under $RELEASES_DIR"
else
  validate_release "$RELEASE_DIR"
  find "$RELEASE_DIR" -type d -exec chmod 755 {} +
  find "$RELEASE_DIR" -type f -exec chmod 644 {} +
fi

# Native-asset manifest + bounded shared compatibility pool. This replaces
# recursive inheritance: only this build's own assets enter the pool, and the
# pool is pruned to the retention window after a successful deploy.
if [ ! -f "$MANIFEST" ]; then
  ck_write_manifest "$ENV_DIR" "$RELEASE_DIR" "$RELEASE_ID" "$ENV_NAME" >/dev/null
fi
ck_sync_shared "$ENV_DIR" "$RELEASE_DIR" "$MANIFEST" \
  || ck_die "could not prepare shared compatibility assets; release not activated"

ck_log "activating $ENV_NAME release $RELEASE_ID (previous: $PREV_NAME)"
ck_switch_current "$ENV_DIR" "releases/$RELEASE_ID"

smoke_ok=0
for attempt in 1 2 3 4 5; do
  if "$SMOKE_SCRIPT" "$SMOKE_URL" "$RELEASE_ID" "$ENV_NAME"; then
    smoke_ok=1
    break
  fi
  ck_log "smoke attempt $attempt failed; retrying"
  sleep 1
done

if [ "$smoke_ok" -eq 1 ]; then
  if ! ck_append_history "$HISTORY" "role=deploy status=success release=$RELEASE_ID previous=$PREV_NAME"; then
    revert_to_previous "history-write-failed"
  fi
  DEPLOY_DONE=1
  ck_log "release $RELEASE_ID is live at $SMOKE_URL"
  ck_prune_releases "$ENV_DIR" "$KEEP_RELEASES" \
    || ck_log "warning: release prune failed (deployment remains successful)"
  ck_prune_shared "$ENV_DIR" "$KEEP_RELEASES" \
    || ck_log "warning: shared asset prune failed (deployment remains successful)"
  printf 'DEPLOYED_RELEASE=%s\n' "$RELEASE_ID"
  exit 0
fi

revert_to_previous smoke