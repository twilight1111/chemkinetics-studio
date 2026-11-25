#!/usr/bin/env bash
# Shared server-side helpers for ChemKinetics Studio deployment.
# Installed root-owned next to the deploy scripts. Sourced, never executed.
#
# Lock protocol (environment-scoped):
#   deploy-release.sh / rollback-release.sh / prune-releases.sh all acquire the
#   same lock before touching <env> and call the ck_* functions below while
#   holding it. The lock is never acquired recursively: deploy/rollback invoke
#   ck_prune_releases/ck_prune_shared directly, not prune-releases.sh.
# Linux uses flock(1) on <env>/.deploy.lock. Non-Linux validation hosts without
# flock use an atomic mkdir lock with stale-owner detection; that fallback is
# NOT the production mechanism.

CK_PRUNED_RELEASES=0
CK_PRUNED_SHARED=0

ck_now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

ck_log() { printf '[%s] %s\n' "${CK_TAG:-deploy}" "$*"; }

ck_fail() { printf '[%s][FAIL] %s\n' "${CK_TAG:-deploy}" "$*" >&2; }

ck_die() { ck_fail "$*"; exit 1; }

ck_assert_env_owner() { # ck_assert_env_owner <env-dir> <environment-name>
  # Defense in depth for account isolation: the login account and the owner of
  # the environment directory must both match the per-environment deploy user
  # configured by init-server.sh. Root maintenance runs are allowed. When the
  # mapping is absent (older configs, test harnesses) the check is skipped with
  # a note; init-server.sh always writes the mapping.
  local env_dir="$1" env_name="$2" expected="" login="" actual=""
  case "$env_name" in
    production) expected="${DEPLOY_USER_PRODUCTION:-}" ;;
    preview)    expected="${DEPLOY_USER_PREVIEW:-}" ;;
  esac
  [ -n "$expected" ] || { ck_log "note: $env_name deploy user is not configured; ownership check skipped"; return 0; }
  login="$(id -un)"
  if [ "$login" != "root" ] && [ "$login" != "$expected" ]; then
    ck_die "$env_name must be operated by '$expected', not '$login'"
  fi
  if actual="$(stat -c '%U' "$env_dir" 2>/dev/null)"; then
    :
  elif actual="$(stat -f '%Su' "$env_dir" 2>/dev/null)"; then
    :
  else
    ck_log "note: stat cannot report $env_dir owner; ownership check skipped"
    return 0
  fi
  [ "$actual" = "$expected" ] || ck_die "$env_dir is owned by '$actual', expected '$expected'; refusing to cross environment boundaries"
}

ck_history_success_ids() { # ck_history_success_ids <history> <keep>
  awk '
    /status=success/ {
      for (i = 1; i <= NF; i++) {
        if ($i ~ /^release=/) { sub(/^release=/, "", $i); print $i }
      }
    }
  ' "$1" 2>/dev/null | tail -n "$2" || true
}

ck_release_success() { # ck_release_success <history> <sha>
  grep -Eq "status=success .*release=$2( |$)" "$1" 2>/dev/null
}

ck_append_history() { # ck_append_history <history> <message>
  printf '%s %s\n' "$(ck_now)" "$2" >> "$1"
}

ck_active_name() { # ck_active_name <env-dir>
  local link="$1/current"
  [ -e "$link" ] || return 0
  basename "$(readlink -f "$link" 2>/dev/null || true)"
}

ck_switch_current() { # ck_switch_current <env-dir> <relative-target>
  local env_dir="$1" target="$2" tmp="$1/.current.tmp.$$"
  ln -sfn "$target" "$tmp"
  mv -Tf "$tmp" "$env_dir/current"
}

ck_lock_acquire() { # ck_lock_acquire <env-dir> [timeout-seconds]
  local env_dir="$1" timeout="${2:-600}" deadline owner
  CK_LOCK_KIND=""
  CK_LOCK_DIR=""
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$env_dir/.deploy.lock"
    if ! flock -w "$timeout" 9; then
      return 1
    fi
    CK_LOCK_KIND="flock"
    return 0
  fi
  CK_LOCK_DIR="$env_dir/.deploy.lock.d"
  deadline=$((SECONDS + timeout))
  while :; do
    if mkdir "$CK_LOCK_DIR" 2>/dev/null; then
      printf '%s\n' "$$" > "$CK_LOCK_DIR/pid"
      CK_LOCK_KIND="dir"
      return 0
    fi
    owner="$(cat "$CK_LOCK_DIR/pid" 2>/dev/null || true)"
    if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
      rm -rf -- "$CK_LOCK_DIR" 2>/dev/null || true
      continue
    fi
    if [ "$SECONDS" -ge "$deadline" ]; then
      return 1
    fi
    sleep 0.2
  done
}

ck_lock_release() {
  if [ "${CK_LOCK_KIND:-}" = "dir" ] && [ -n "${CK_LOCK_DIR:-}" ]; then
    rm -rf -- "$CK_LOCK_DIR" 2>/dev/null || true
  fi
  CK_LOCK_KIND=""
  CK_LOCK_DIR=""
}

ck_write_manifest() { # ck_write_manifest <env-dir> <release-dir> <sha> <env-name>
  local env_dir="$1" release_dir="$2" sha="$3" env_name="$4"
  local manifest_dir="$env_dir/manifests"
  local manifest="$manifest_dir/$sha.manifest"
  local tmp="$manifest_dir/.$sha.tmp.$$"
  mkdir -p "$manifest_dir"
  {
    printf '# chemkinetics release manifest v1\n'
    printf 'release=%s\n' "$sha"
    printf 'environment=%s\n' "$env_name"
    printf 'created=%s\n' "$(ck_now)"
    (
      cd "$release_dir" || exit 1
      find assets -type f -print | LC_ALL=C sort | while IFS= read -r rel; do
        printf 'asset\t%s\t%s\n' "$(sha256sum "$rel" | awk '{print $1}')" "$rel"
      done
    )
  } > "$tmp"
  mv -f -- "$tmp" "$manifest"
  printf '%s\n' "$manifest"
}

ck_manifest_assets() { # ck_manifest_assets <manifest>
  awk -F '\t' '$1 == "asset" { print $3 }' "$1"
}

ck_sync_shared() { # ck_sync_shared <env-dir> <release-dir> <manifest>
  # Compatibility pool for already-open pages and rollback. Only native assets
  # of successful releases are added, and the pool is pruned to the retention
  # window, so total disk usage is bounded (no recursive inheritance).
  local env_dir="$1" release_dir="$2" manifest="$3"
  local kind hash rel src dst tmp
  [ -f "$manifest" ] || return 1
  while IFS=$'\t' read -r kind hash rel; do
    [ "$kind" = "asset" ] || continue
    src="$release_dir/$rel"
    [ -f "$src" ] || { ck_fail "manifest asset missing from release: $rel"; return 1; }
    dst="$env_dir/shared/$rel"
    mkdir -p "$(dirname "$dst")"
    if [ -e "$dst" ]; then
      if ! cmp -s "$src" "$dst"; then
        ck_fail "shared asset name collision with different content: $rel"
        return 1
      fi
      continue
    fi
    tmp="$dst.tmp.$$"
    cp -p -- "$src" "$tmp"
    chmod 644 "$tmp"
    mv -f -- "$tmp" "$dst"
  done < "$manifest"
  return 0
}

ck_prune_releases() { # ck_prune_releases <env-dir> <keep>
  local env_dir="$1" keep="$2"
  local releases_dir="$env_dir/releases"
  local history="$env_dir/deploy-history.log"
  local manifests="$env_dir/manifests"
  local active keep_list dir name
  [ -d "$releases_dir" ] || return 0
  active="$(ck_active_name "$env_dir")"
  keep_list="$(ck_history_success_ids "$history" "$keep")"
  if [ -n "$active" ]; then
    keep_list="$(printf '%s\n%s\n' "$keep_list" "$active" | awk 'NF' | sort -u)"
  fi
  for dir in "$releases_dir"/*; do
    [ -d "$dir" ] || continue
    name="$(basename "$dir")"
    [[ "$name" =~ ^[0-9a-f]{40}$ ]] || continue
    [ "$name" = "$active" ] && continue
    if printf '%s\n' "$keep_list" | grep -qx "$name"; then
      continue
    fi
    printf '[prune] removing release %s\n' "$name"
    rm -rf -- "$dir"
    CK_PRUNED_RELEASES=$((CK_PRUNED_RELEASES + 1))
  done
  if [ -d "$manifests" ]; then
    for dir in "$manifests"/*.manifest; do
      [ -f "$dir" ] || continue
      name="$(basename "$dir" .manifest)"
      [[ "$name" =~ ^[0-9a-f]{40}$ ]] || continue
      if printf '%s\n' "$keep_list" | grep -qx "$name"; then
        continue
      fi
      rm -f -- "$dir"
    done
  fi
  return 0
}

ck_prune_shared() { # ck_prune_shared <env-dir> <keep>
  local env_dir="$1" keep="$2"
  local shared="$env_dir/shared"
  local history="$env_dir/deploy-history.log"
  local manifests="$env_dir/manifests"
  local active keep_list id manifest keep_assets f rel
  [ -d "$shared/assets" ] || return 0
  keep_list="$(ck_history_success_ids "$history" "$keep")"
  active="$(ck_active_name "$env_dir")"
  if [ -n "$active" ]; then
    keep_list="$(printf '%s\n%s\n' "$keep_list" "$active" | awk 'NF' | sort -u)"
  fi
  keep_assets="$(mktemp)"
  for id in $keep_list; do
    manifest="$manifests/$id.manifest"
    if [ -f "$manifest" ]; then
      ck_manifest_assets "$manifest" >> "$keep_assets"
    fi
  done
  while IFS= read -r f; do
    rel="${f#"$shared/"}"
    if ! grep -Fqx "$rel" "$keep_assets"; then
      rm -f -- "$f"
      CK_PRUNED_SHARED=$((CK_PRUNED_SHARED + 1))
    fi
  done < <(find "$shared/assets" -type f 2>/dev/null || true)
  find "$shared" -mindepth 1 -type d -empty -delete 2>/dev/null || true
  rm -f -- "$keep_assets"
  return 0
}

ck_remove_unpublished() { # ck_remove_unpublished <env-dir> <release-dir> <manifest> <keep>
  local env_dir="$1" release_dir="$2" manifest="$3" keep="$4"
  local active
  [ -d "$release_dir" ] || return 0
  active="$(ck_active_name "$env_dir")"
  [ "$active" = "$(basename "$release_dir")" ] && return 0
  rm -rf -- "$release_dir"
  rm -f -- "$manifest"
  ck_prune_shared "$env_dir" "$keep" || true
  return 0
}