#!/usr/bin/env bash
# One-time/idempotent server preparation for ChemKinetics Studio dual-environment
# deployment. Run as root on the collaborator-provided Linux server.
#
# This script does NOT install packages, modify the firewall, or touch unrelated
# sites. It creates one deploy user per environment, 750 per-environment release
# directories (owned by that account, group-readable by the web server), installs
# the deploy scripts root-owned, writes the deploy config, and (optionally)
# installs the Nginx site configs.
#
# Usage: init-server.sh [--with-nginx] [--reload] [--force-configs]
#   --with-nginx     copy nginx/*.conf (and the preview snippet) into the Nginx
#                    config directories (no overwrite by default)
#   --reload         run `nginx -t` and reload nginx after installing configs
#   --force-configs  overwrite existing target config files (requires --with-nginx)
#
# Optional environment:
#   SITE_BASE=/var/www/chemkinetics-studio
#   DEPLOY_USER_PRODUCTION=ckdeploy-prod
#   DEPLOY_USER_PREVIEW=ckdeploy-prev
#   DEPLOY_USER=...     legacy single account for BOTH environments; setting it
#                       disables account isolation and is reported as a warning
#   WEB_GROUP=www-data  group that owns the 750 environment directories so the
#                       web server can read them (auto-detected when omitted)
#   NGINX_CONF_DIR=/etc/nginx/conf.d
#   NGINX_SNIPPET_DIR=/etc/nginx/snippets
set -Eeuo pipefail

die() { printf '[init][FAIL] %s\n' "$*" >&2; exit 1; }
log() { printf '[init] %s\n' "$*"; }

[ "$(id -u)" -eq 0 ] || die "run as root"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PACKAGE_DIR="$(dirname "$SCRIPT_DIR")"
NGINX_SRC_DIR="$PACKAGE_DIR/nginx"

SITE_BASE="${SITE_BASE:-/var/www/chemkinetics-studio}"
if [ -n "${DEPLOY_USER:-}" ]; then
  PROD_USER="${DEPLOY_USER_PRODUCTION:-$DEPLOY_USER}"
  PREV_USER="${DEPLOY_USER_PREVIEW:-$DEPLOY_USER}"
  log "warning: DEPLOY_USER is set; both environments will use '$PROD_USER'. Account isolation is NOT enforced this way."
else
  PROD_USER="${DEPLOY_USER_PRODUCTION:-ckdeploy-prod}"
  PREV_USER="${DEPLOY_USER_PREVIEW:-ckdeploy-prev}"
fi
[ "$PROD_USER" != "$PREV_USER" ] || log "warning: production and preview share the deploy account '$PROD_USER'; only directory permissions separate them"
WEB_GROUP="${WEB_GROUP:-$(id -gn www-data 2>/dev/null || id -gn nginx 2>/dev/null || true)}"
if [ -z "$WEB_GROUP" ]; then
  WEB_GROUP="$(id -gn "$PROD_USER" 2>/dev/null || echo root)"
  log "warning: neither www-data nor nginx group was found; using '$WEB_GROUP'. Set WEB_GROUP so the web server can traverse the 750 environment directories."
fi
BIN_DIR="/opt/chemkinetics-studio/bin"
CONF_DIR="/etc/chemkinetics-studio"
CONF_FILE="$CONF_DIR/deploy.conf"
NGINX_CONF_DIR="${NGINX_CONF_DIR:-/etc/nginx/conf.d}"
NGINX_SNIPPET_DIR="${NGINX_SNIPPET_DIR:-/etc/nginx/snippets}"
HTPASSWD_FILE="/etc/nginx/chemkinetics-preview.htpasswd"

WITH_NGINX=0
RELOAD=0
FORCE_CONFIGS=0
for arg in "$@"; do
  case "$arg" in
    --with-nginx) WITH_NGINX=1 ;;
    --reload) RELOAD=1 ;;
    --force-configs) FORCE_CONFIGS=1 ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) die "unknown argument: $arg" ;;
  esac
done
[ "$FORCE_CONFIGS" -eq 1 ] && [ "$WITH_NGINX" -eq 0 ] && die "--force-configs requires --with-nginx"

command -v curl >/dev/null || die "curl is required"
command -v rsync >/dev/null || die "rsync is required"
command -v nginx >/dev/null || log "warning: nginx not found; install it before enabling sites"

# --- deploy users (one per environment) ----------------------------------
ensure_user() { # ensure_user <name>
  local user="$1"
  if ! getent group "$user" >/dev/null; then
    groupadd --system "$user"
    log "created group $user"
  fi
  if ! id -u "$user" >/dev/null 2>&1; then
    useradd --system --gid "$user" --home-dir "/var/lib/$user" --create-home --shell /bin/bash "$user"
    log "created user $user (no password; install only this environment's CI public key)"
  else
    log "user $user already exists"
  fi
  install -d -m 700 -o "$user" -g "$user" "/var/lib/$user/.ssh"
}
ensure_user "$PROD_USER"
ensure_user "$PREV_USER"

# --- release directories --------------------------------------------------
# The site root is world-traversable; each environment directory is 750 and
# owned by its own deploy account, so the two accounts cannot read or modify
# each other's releases while the web server group keeps read access.
install -d -m 755 -o root -g root "$SITE_BASE"
for env_name in production preview; do
  if [ "$env_name" = "production" ]; then env_user="$PROD_USER"; else env_user="$PREV_USER"; fi
  install -d -m 750 -o "$env_user" -g "$WEB_GROUP" "$SITE_BASE/$env_name"
  for sub in releases incoming manifests shared; do
    install -d -m 750 -o "$env_user" -g "$WEB_GROUP" "$SITE_BASE/$env_name/$sub"
  done
done
log "release/manifest/shared directories ready under $SITE_BASE (750, per-environment owners)"

# --- deploy scripts -------------------------------------------------------
install -d -m 755 -o root -g root "$BIN_DIR"
for script in lib.sh deploy-release.sh rollback-release.sh smoke-check.sh prune-releases.sh; do
  [ -f "$SCRIPT_DIR/$script" ] || die "missing script in package: $script"
  install -m 755 -o root -g root "$SCRIPT_DIR/$script" "$BIN_DIR/$script"
done
log "deploy scripts installed in $BIN_DIR (root-owned, read-only for $DEPLOY_USER)"

# --- deploy configuration -------------------------------------------------
install -d -m 755 -o root -g root "$CONF_DIR"
if [ ! -f "$CONF_FILE" ]; then
  cat > "$CONF_FILE" <<EOF
# ChemKinetics Studio deployment configuration (root-owned, no credentials).
DEPLOY_USER_PRODUCTION=$PROD_USER
DEPLOY_USER_PREVIEW=$PREV_USER
SITE_BASE=$SITE_BASE
KEEP_RELEASES=5
LOCK_TIMEOUT=600
SMOKE_URL_PRODUCTION=http://127.0.0.1:8080
# Preview smoke uses the loopback-only, auth-free listener (not the public
# authenticated 8081 listener, which is reachable only through a secure tunnel).
SMOKE_URL_PREVIEW=http://127.0.0.1:18081
EOF
  chown root:root "$CONF_FILE"
  chmod 644 "$CONF_FILE"
  log "wrote $CONF_FILE"
else
  log "keeping existing $CONF_FILE"
  if ! grep -q '^DEPLOY_USER_PRODUCTION=' "$CONF_FILE" || ! grep -q '^DEPLOY_USER_PREVIEW=' "$CONF_FILE"; then
    log "warning: $CONF_FILE has no per-environment deploy users; add DEPLOY_USER_PRODUCTION=$PROD_USER and DEPLOY_USER_PREVIEW=$PREV_USER to enable the ownership check"
  fi
fi

# --- nginx configs and preview auth --------------------------------------
if [ "$WITH_NGINX" -eq 1 ]; then
  command -v nginx >/dev/null || die "nginx not installed; cannot install site configs"
  install -d -m 755 -o root -g root "$NGINX_CONF_DIR"
  install -d -m 755 -o root -g root "$NGINX_SNIPPET_DIR"

  snippet_target="$NGINX_SNIPPET_DIR/chemkinetics-preview-locations.conf"
  [ -f "$NGINX_SRC_DIR/chemkinetics-preview-locations.conf" ] || die "missing nginx candidate: chemkinetics-preview-locations.conf"
  if [ -e "$snippet_target" ] && [ "$FORCE_CONFIGS" -ne 1 ]; then
    log "keeping existing $snippet_target (use --force-configs to overwrite)"
  else
    install -m 644 -o root -g root "$NGINX_SRC_DIR/chemkinetics-preview-locations.conf" "$snippet_target"
    log "installed $snippet_target"
  fi

  for conf in chemkinetics-production.conf chemkinetics-preview.conf; do
    [ -f "$NGINX_SRC_DIR/$conf" ] || die "missing nginx candidate: $conf"
    target="$NGINX_CONF_DIR/$conf"
    if [ -e "$target" ] && [ "$FORCE_CONFIGS" -ne 1 ]; then
      log "keeping existing $target (use --force-configs to overwrite)"
    else
      install -m 644 -o root -g root "$NGINX_SRC_DIR/$conf" "$target"
      log "installed $target"
    fi
  done

  if [ ! -f "$HTPASSWD_FILE" ]; then
    nginx_group="$(id -gn www-data 2>/dev/null || id -gn nginx 2>/dev/null || echo root)"
    install -m 640 -o root -g "$nginx_group" /dev/null "$HTPASSWD_FILE"
    log "WARNING: $HTPASSWD_FILE is empty. External preview access will fail until you run:"
    log "  htpasswd -B $HTPASSWD_FILE <preview-user>"
  else
    log "keeping existing $HTPASSWD_FILE"
  fi

  nginx -t
  if [ "$RELOAD" -eq 1 ]; then
    nginx -s reload
    log "nginx reloaded"
  else
    log "nginx configuration tested; run 'nginx -s reload' to activate"
  fi
else
  log "nginx configs NOT installed (pass --with-nginx); candidate files are in $NGINX_SRC_DIR"
fi

log "server initialization complete"
log "next: add the production CI public key to /var/lib/$PROD_USER/.ssh/authorized_keys (restricted options)"
log "next: add the preview CI public key to /var/lib/$PREV_USER/.ssh/authorized_keys (restricted options)"
log "next: use distinct keys/accounts for the production and preview Environments; different keys alone are not directory isolation"
log "next: configure /etc/nginx/chemkinetics-preview.htpasswd and the HTTPS/tunnel channel for preview"
log "next: the preview site listens on 127.0.0.1:8081 only; expose it through an SSH tunnel or HTTPS reverse proxy (never plain public HTTP)"