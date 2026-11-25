#!/usr/bin/env bash
# Prune old release directories and the bounded shared asset pool.
# Keeps the newest N successful releases and always keeps the active release.
# Only 40-hex directories under releases/ are ever removed.
# Usage: prune-releases.sh <production|preview> [keep-count]
#
# Runs under the same environment lock as deploy-release.sh/rollback-release.sh.
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$SCRIPT_DIR/lib.sh"

DEPLOY_CONF="${DEPLOY_CONF:-/etc/chemkinetics-studio/deploy.conf}"
if [ -r "$DEPLOY_CONF" ]; then
  # shellcheck disable=SC1090
  . "$DEPLOY_CONF"
fi

SITE_BASE="${SITE_BASE:-/var/www/chemkinetics-studio}"
LOCK_TIMEOUT="${LOCK_TIMEOUT:-600}"

CK_TAG=prune
ENV_NAME="${1:-}"
KEEP="${2:-${KEEP_RELEASES:-5}}"

case "$ENV_NAME" in production|preview) ;; *) ck_die "environment must be 'production' or 'preview'" ;; esac
[[ "$KEEP" =~ ^[0-9]+$ ]] || ck_die "keep count must be a non-negative integer"
[ "$KEEP" -ge 1 ] || ck_die "keep count must be at least 1"

ENV_DIR="$SITE_BASE/$ENV_NAME"
RELEASES_DIR="$ENV_DIR/releases"

[ -d "$RELEASES_DIR" ] || exit 0
ck_assert_env_owner "$ENV_DIR" "$ENV_NAME"

ck_lock_acquire "$ENV_DIR" "$LOCK_TIMEOUT" || ck_die "could not acquire the $ENV_NAME deployment lock within ${LOCK_TIMEOUT}s"
trap 'ck_lock_release || true' EXIT

ck_prune_releases "$ENV_DIR" "$KEEP"
ck_prune_shared "$ENV_DIR" "$KEEP"

printf '[prune] %s: kept %s successful release(s), removed %s old release director(ies) and %s shared asset(s)\n' \
  "$ENV_NAME" "$KEEP" "$CK_PRUNED_RELEASES" "$CK_PRUNED_SHARED"