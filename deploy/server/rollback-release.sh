#!/usr/bin/env bash
# Roll back a ChemKinetics Studio environment to a previously successful release.
# Usage: rollback-release.sh <production|preview> [40-hex-release-id]
#        rollback-release.sh <production|preview> --recover-failed <failed-sha> <previous-sha|none>
# Without a release id, the most recent successful release different from the
# active one is chosen from the deploy history.
#
# `--recover-failed` is the transactional recovery used by CI after a failed
# public smoke test. Under the same lock it acts only while `current` still
# points at <failed-sha>: it restores <previous-sha> when that release is still
# on disk, otherwise the newest successful release still on disk, and when
# nothing older exists (first deploy) it discards the failed deployment and
# clears `current`. If `current` has moved on (concurrent deploy), it changes
# nothing and reports RECOVERY_NOT_APPLICABLE. No workflow ever removes
# `current` directly.
#
# Runs under the same environment lock as deploy-release.sh and prune-releases.sh.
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

CK_TAG=rollback
ENV_NAME="${1:-}"
MODE=rollback
REQUESTED=""
FAILED=""
PREVIOUS_HINT="none"

if [ "${2:-}" = "--recover-failed" ]; then
  MODE=recover
  FAILED="${3:-}"
  PREVIOUS_HINT="${4:-none}"
  [[ "$FAILED" =~ ^[0-9a-f]{40}$ ]] || ck_die "--recover-failed requires a 40-character lowercase hex commit sha"
  if [ "$PREVIOUS_HINT" != "none" ] && ! [[ "$PREVIOUS_HINT" =~ ^[0-9a-f]{40}$ ]]; then
    ck_die "previous release must be 'none' or a 40-character lowercase hex commit sha"
  fi
else
  REQUESTED="${2:-}"
fi

case "$ENV_NAME" in
  production) SMOKE_URL="${SMOKE_URL_PRODUCTION:-http://127.0.0.1:8080}" ;;
  preview)    SMOKE_URL="${SMOKE_URL_PREVIEW:-http://127.0.0.1:18081}" ;;
  *) ck_die "environment must be 'production' or 'preview'" ;;
esac

if [ -n "$REQUESTED" ]; then
  [[ "$REQUESTED" =~ ^[0-9a-f]{40}$ ]] || ck_die "release id must be a 40-character lowercase hex commit sha"
fi
{ [[ "$KEEP_RELEASES" =~ ^[0-9]+$ ]] && [ "$KEEP_RELEASES" -ge 1 ]; } || ck_die "KEEP_RELEASES must be an integer >= 1"

ENV_DIR="$SITE_BASE/$ENV_NAME"
RELEASES_DIR="$ENV_DIR/releases"
CURRENT_LINK="$ENV_DIR/current"
HISTORY="$ENV_DIR/deploy-history.log"
MANIFEST_DIR="$ENV_DIR/manifests"

DONE=0
SWITCHED=0
CURRENT_NAME=""
TARGET=""

cleanup() {
  local rc=$?
  if [ "$DONE" -eq 0 ] && [ "$SWITCHED" -eq 1 ] && [ -n "$CURRENT_NAME" ] \
     && [ "$(ck_active_name "$ENV_DIR")" = "$TARGET" ]; then
    ck_fail "rollback did not complete; restoring $CURRENT_NAME"
    ck_switch_current "$ENV_DIR" "releases/$CURRENT_NAME" || ck_fail "could not restore $CURRENT_NAME; manual intervention required"
  fi
  ck_lock_release || true
  exit "$rc"
}
trap cleanup EXIT

revert_to_current() { # revert_to_current <reason>
  local reason="$1"
  ck_log "rollback target failed ($reason); restoring $CURRENT_NAME"
  ck_switch_current "$ENV_DIR" "releases/$CURRENT_NAME" \
    || ck_die "could not restore $CURRENT_NAME after $reason; manual intervention required"
  SWITCHED=0
  ck_append_history "$HISTORY" "role=rollback status=reverted release=$TARGET previous=$CURRENT_NAME reason=$reason" \
    || ck_fail "could not record rollback revert in history"
  ck_die "rollback to $TARGET failed ($reason); $CURRENT_NAME remains active"
}

[ -d "$ENV_DIR" ] || ck_die "environment directory not found: $ENV_DIR"
ck_assert_env_owner "$ENV_DIR" "$ENV_NAME"
mkdir -p "$RELEASES_DIR" "$MANIFEST_DIR" "$ENV_DIR/shared"

ck_lock_acquire "$ENV_DIR" "$LOCK_TIMEOUT" || ck_die "could not acquire the $ENV_NAME deployment lock within ${LOCK_TIMEOUT}s"

[ ! -d "$HISTORY" ] || ck_die "deploy history path is a directory: $HISTORY"
: >> "$HISTORY" 2>/dev/null || ck_die "deploy history is not writable: $HISTORY"

if [ "$MODE" = "recover" ] && [ ! -e "$CURRENT_LINK" ] && [ ! -L "$CURRENT_LINK" ]; then
  printf 'RECOVERY_NOT_APPLICABLE=current:none\n'
  DONE=1
  exit 0
fi

[ -e "$CURRENT_LINK" ] || [ -L "$CURRENT_LINK" ] || ck_die "no active release for $ENV_NAME"
CURRENT_DIR="$(readlink -f "$CURRENT_LINK" 2>/dev/null || true)"
{ [ -n "$CURRENT_DIR" ] && [ -d "$CURRENT_DIR" ]; } || ck_die "active symlink is broken: $CURRENT_LINK"
CURRENT_NAME="$(basename "$CURRENT_DIR")"
[[ "$CURRENT_NAME" =~ ^[0-9a-f]{40}$ ]] || ck_die "active release is not a commit-sha directory: $CURRENT_NAME"
[ "$(dirname "$CURRENT_DIR")" = "$(readlink -f "$RELEASES_DIR")" ] \
  || ck_die "current points outside $RELEASES_DIR"

if [ "$MODE" = "recover" ] && [ "$CURRENT_NAME" != "$FAILED" ]; then
  # A newer deploy won the race; recovery must not touch that release.
  printf 'RECOVERY_NOT_APPLICABLE=current:%s\n' "$CURRENT_NAME"
  DONE=1
  exit 0
fi

choose_previous() { # choose_previous <release-to-exclude>
  local exclude="$1" line rel
  while IFS= read -r line; do
    case "$line" in *status=success*) ;; *) continue ;; esac
    rel="$(printf '%s\n' "$line" | sed -n 's/.*release=\([0-9a-f]\{40\}\).*/\1/p')"
    [ -n "$rel" ] || continue
    [ "$rel" = "$exclude" ] && continue
    [ -d "$RELEASES_DIR/$rel" ] || continue
    printf '%s\n' "$rel"
    return 0
  done < <(awk '{ lines[NR] = $0 } END { for (i = NR; i > 0; i--) print lines[i] }' "$HISTORY" 2>/dev/null || true)
  return 1
}

if [ "$MODE" = "recover" ]; then
  TARGET=""
  # A hint equal to the failed release (same-SHA re-activation that then failed
  # the public smoke) is not a rollback target; fall back to an older release.
  if [ "$PREVIOUS_HINT" != "none" ] && [ "$PREVIOUS_HINT" != "$FAILED" ] \
     && [ -d "$RELEASES_DIR/$PREVIOUS_HINT" ] \
     && ck_release_success "$HISTORY" "$PREVIOUS_HINT"; then
    TARGET="$PREVIOUS_HINT"
  fi
  if [ -z "$TARGET" ]; then
    TARGET="$(choose_previous "$FAILED")" || TARGET=""
  fi
  if [ -z "$TARGET" ]; then
    ck_log "no earlier successful release on disk; discarding failed release $FAILED"
    rm -f -- "$CURRENT_LINK" || ck_die "could not clear current for failed first deploy"
    ck_append_history "$HISTORY" "role=recovery status=discarded release=$FAILED previous=none reason=public-smoke" \
      || ck_die "could not record discarded first deploy in history"
    ck_remove_unpublished "$ENV_DIR" "$RELEASES_DIR/$FAILED" "$MANIFEST_DIR/$FAILED.manifest" "$KEEP_RELEASES" || true
    ck_prune_releases "$ENV_DIR" "$KEEP_RELEASES" || true
    DONE=1
    printf 'DISCARDED_CURRENT=%s\n' "$FAILED"
    exit 0
  fi
elif [ -n "$REQUESTED" ]; then
  [ "$REQUESTED" = "$CURRENT_NAME" ] && ck_die "requested release is already active"
  [ -d "$RELEASES_DIR/$REQUESTED" ] || ck_die "release directory not found: $REQUESTED"
  ck_release_success "$HISTORY" "$REQUESTED" || ck_die "release $REQUESTED has no successful deploy record"
  TARGET="$REQUESTED"
else
  TARGET="$(choose_previous "$CURRENT_NAME")" || ck_die "no previous successful release available for rollback"
fi

# The target is immutable and already validated when it was first deployed;
# still reject symlinks/special files before re-serving it.
bad="$(find "$RELEASES_DIR/$TARGET" \( -type l -o \( ! -type f ! -type d \) \) -print -quit)"
[ -z "$bad" ] || ck_die "rollback target contains a symlink or special file: $bad"

# Rebuild the compatibility pool for the target before switching so open pages
# from that release keep working even if the pool was pruned meanwhile.
if [ ! -f "$MANIFEST_DIR/$TARGET.manifest" ]; then
  ck_write_manifest "$ENV_DIR" "$RELEASES_DIR/$TARGET" "$TARGET" "$ENV_NAME" >/dev/null
fi
ck_sync_shared "$ENV_DIR" "$RELEASES_DIR/$TARGET" "$MANIFEST_DIR/$TARGET.manifest" \
  || ck_die "could not prepare shared assets for $TARGET; rollback not started"

ck_log "rolling back $ENV_NAME from $CURRENT_NAME to $TARGET"
ck_switch_current "$ENV_DIR" "releases/$TARGET"
SWITCHED=1

smoke_ok=0
for attempt in 1 2 3 4 5; do
  if "$SMOKE_SCRIPT" "$SMOKE_URL" "$TARGET" "$ENV_NAME"; then
    smoke_ok=1
    break
  fi
  ck_log "smoke attempt $attempt failed; retrying"
  sleep 1
done

if [ "$smoke_ok" -eq 1 ]; then
  if [ "$MODE" = "recover" ]; then
    record="role=recovery status=success release=$TARGET previous=$FAILED reason=public-smoke"
  else
    record="role=rollback status=success release=$TARGET previous=$CURRENT_NAME"
  fi
  if ! ck_append_history "$HISTORY" "$record"; then
    revert_to_current "history-write-failed"
  fi
  DONE=1
  ck_log "rollback complete: $TARGET is live at $SMOKE_URL"
  ck_prune_releases "$ENV_DIR" "$KEEP_RELEASES" \
    || ck_log "warning: release prune failed (rollback remains successful)"
  ck_prune_shared "$ENV_DIR" "$KEEP_RELEASES" \
    || ck_log "warning: shared asset prune failed (rollback remains successful)"
  printf 'ROLLED_BACK_TO=%s\n' "$TARGET"
  exit 0
fi

revert_to_current smoke