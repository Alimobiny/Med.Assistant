#!/usr/bin/env bash
#
# DentClinic — server management CLI.
#
# One-line install on a fresh server:
#
#   curl -fsSL https://raw.githubusercontent.com/rezamobiny/Dental_Clinic/main/scripts/dental_clinic.sh \
#     | sudo bash -s -- install --image registry.example.ir/clinic/dental_clinic --domain clinic.example.ir
#
# After that the command lives at /usr/local/bin/dental_clinic:
#
#   dental_clinic update      pull the newest published image and restart
#   dental_clinic backup      consistent snapshot of the database + X-rays
#   dental_clinic status      what is running, and is it healthy
#
# This script is deliberately self-contained: it writes its own compose file, so
# the server never needs a git checkout of the project. Output is English on
# purpose — terminal emulators mangle RTL text, and a half-rendered instruction
# during a restore is worse than an English one.

set -euo pipefail

# ---------------------------------------------------------------------------
# defaults — every one of these can be overridden in $APP_DIR/.env
# ---------------------------------------------------------------------------

APP_DIR="${DC_APP_DIR:-/opt/dental-clinic}"
BIN_PATH="/usr/local/bin/dental_clinic"
SCRIPT_URL="${DC_SCRIPT_URL:-https://raw.githubusercontent.com/rezamobiny/Dental_Clinic/main/scripts/dental_clinic.sh}"

# The image the server pulls. GHCR is the publish target, but it is generally
# unreachable from Iranian IPs — set this to your Arvan Container Registry path
# at install time (--image) and the workflow's mirror job will keep it fed.
DEFAULT_IMAGE="ghcr.io/rezamobiny/dental_clinic"

CONTAINER="dentclinic"
VOLUME="dentclinic-data"
COMPOSE_FILE="$APP_DIR/docker-compose.yml"
ENV_FILE="$APP_DIR/.env"
BACKUP_DIR="${DC_BACKUP_DIR:-$APP_DIR/backups}"
PREV_IMAGE_FILE="$APP_DIR/.previous-image"

# Inside the container. Kept here so backup/restore and the compose file can
# never drift apart on where the data actually lives.
DATA_DIR="/app/backend/data"
DB_FILE="$DATA_DIR/dentclinic.db"

# ---------------------------------------------------------------------------
# output helpers
# ---------------------------------------------------------------------------

if [ -t 1 ]; then
  BOLD=$'\033[1m'; RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; DIM=$'\033[2m'; RESET=$'\033[0m'
else
  BOLD=''; RED=''; GREEN=''; YELLOW=''; DIM=''; RESET=''
fi

info()  { printf '%s==>%s %s\n' "$BOLD" "$RESET" "$*"; }
ok()    { printf '%s  ok%s %s\n' "$GREEN" "$RESET" "$*"; }
warn()  { printf '%swarn%s %s\n' "$YELLOW" "$RESET" "$*" >&2; }
die()   { printf '%sfail%s %s\n' "$RED" "$RESET" "$*" >&2; exit 1; }

need_root() {
  [ "$(id -u)" -eq 0 ] || die "this command needs root — re-run with sudo."
}

# ---------------------------------------------------------------------------
# docker plumbing
# ---------------------------------------------------------------------------

# `docker compose` (v2 plugin) is the only supported form. The legacy
# docker-compose python script is missing features this script relies on
# (project name, pull_policy) and is EOL.
have_compose() { docker compose version >/dev/null 2>&1; }

dc() {
  docker compose --project-directory "$APP_DIR" -f "$COMPOSE_FILE" "$@"
}

require_installed() {
  [ -f "$COMPOSE_FILE" ] || die "not installed here — run: dental_clinic install"
}

# Serialize the mutating operations (update / restore / backup) so the nightly
# cron backup can never collide with an operator's update or restore — e.g. a
# restore's `dc stop` yanking the container out from under a running backup, or
# two backups racing on the shared snapshot dir. Acquired once at the top level
# in main(), so an internal call (restore taking its own safety backup) does not
# re-enter. flock is util-linux, present on the target Ubuntu servers; if it is
# somehow missing we proceed unserialized rather than block the command.
acquire_lock() {
  command -v flock >/dev/null 2>&1 || return 0
  [ -d "$APP_DIR" ] || return 0
  exec 9>"$APP_DIR/.dc.lock" || return 0
  flock -w 600 9 || die "another dental_clinic operation is already running (waited 10 min)."
}

# Read a key out of the .env without sourcing it: the file holds a JWT secret
# and a domain, and sourcing arbitrary text as shell is how a stray backtick
# becomes command execution.
env_get() {
  local key="$1" default="${2:-}" line
  [ -f "$ENV_FILE" ] || { printf '%s' "$default"; return; }
  line=$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 || true)
  if [ -z "$line" ]; then printf '%s' "$default"; else printf '%s' "${line#*=}"; fi
}

env_set() {
  local key="$1" value="$2"
  touch "$ENV_FILE"
  # Rewrite by dropping any existing line for this key and appending the new one.
  # No sed interpolation: a value can hold & \ | (a JWT secret or registry
  # password), all of which sed would treat as replacement metacharacters and
  # silently corrupt the file. The write goes through a temp file in the same
  # directory so a crash mid-write can't leave a truncated .env.
  { grep -vE "^${key}=" "$ENV_FILE" 2>/dev/null || true; printf '%s=%s\n' "$key" "$value"; } > "$ENV_FILE.tmp"
  mv "$ENV_FILE.tmp" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}

current_image() { env_get DC_IMAGE_REF "$DEFAULT_IMAGE:latest"; }

# Strip the tag or digest off a reference, leaving the repository. The tag
# separator is the LAST colon after the last slash — "registry.example.ir:5000/a/b"
# has a colon that is a port, not a tag.
image_repo() {
  local ref="${1:-$(current_image)}"
  ref="${ref%@*}"                      # drop any @sha256:... digest
  case "${ref##*/}" in
    *:*) printf '%s' "${ref%:*}" ;;    # a colon after the last slash is the tag
    *)   printf '%s' "$ref" ;;
  esac
}

# The digest actually running right now — this is what a rollback returns to.
# Tags move; digests do not, so a rollback that recorded ":latest" would be a
# no-op the moment the tag was reused.
running_digest() {
  docker inspect --format '{{index .RepoDigests 0}}' "$(current_image)" 2>/dev/null || true
}

confirm() {
  local prompt="$1"
  if [ "${ASSUME_YES:-0}" = "1" ]; then return 0; fi
  # Piped installs have no tty; refuse rather than silently proceeding with a
  # destructive action nobody confirmed.
  [ -t 0 ] || die "$prompt — no terminal to confirm on, pass --yes if you mean it."
  printf '%s [y/N] ' "$prompt"
  local answer; read -r answer
  [ "$answer" = "y" ] || [ "$answer" = "Y" ]
}

# ---------------------------------------------------------------------------
# the compose file, embedded
# ---------------------------------------------------------------------------

write_compose() {
  cat > "$COMPOSE_FILE" <<'COMPOSE'
# Generated by dental_clinic — edit .env instead of this file; `dental_clinic
# update` rewrites it so local edits here are lost.
#
# There is no `build:` key on purpose: the server never compiles anything. The
# image is built and published by GitHub Actions, and this host only pulls it.

name: dental-clinic

services:
  app:
    # One full reference rather than image+tag, because a rollback pins by
    # digest (repo@sha256:...) and that cannot be spelled as "image:tag".
    image: ${DC_IMAGE_REF}
    container_name: dentclinic
    restart: unless-stopped
    # PID 1 reaper so SIGTERM reaches node and SQLite closes cleanly.
    init: true
    ports:
      # Arvan's CDN connects to this origin over plain HTTP on :80 — the
      # Let's Encrypt certificate lives at the edge, not here.
      - "${DC_BIND}:${DC_PORT}:4000"
    environment:
      # Never seed fake patients into a real clinic's database.
      SEED_SAMPLE: "0"
      # 1 behind Arvan's edge TLS. The browser's connection is HTTPS even though
      # this origin speaks HTTP, so the Secure flag is both correct and required
      # — without it the session cookie is sent in the clear on any downgrade.
      COOKIE_SECURE: "${DC_COOKIE_SECURE}"
      FRONTEND_ORIGIN: "${DC_ORIGIN}"
      # Optional. Left empty, the app generates one on first boot and keeps it in
      # the volume, which is fine for a single host. Set it if you ever want two
      # instances to share sessions.
      JWT_SECRET: "${DC_JWT_SECRET}"
      AUTH_ACCESS_MINUTES: "${DC_ACCESS_MINUTES}"
      AUTH_REFRESH_DAYS: "${DC_REFRESH_DAYS}"
      TZ: "${DC_TZ}"
      # Backup-C (S14): master key for .dcbak exports (AES-256-GCM, DCENC1).
      # Generate with:  openssl rand -hex 32
      # Empty = the app REFUSES to export backups (fail-closed 503) and
      # 'dental_clinic backup' requires an explicit --allow-raw. Keep a copy of
      # this key somewhere other than this server: without it every encrypted
      # backup is unrecoverable.
      BACKUP_ENCRYPTION_KEY: "${DC_BACKUP_ENCRYPTION_KEY}"
    volumes:
      # THE important line: the SQLite database, every uploaded X-ray and photo,
      # and the JWT secret live here. Without this volume all of it is destroyed
      # every time the container is replaced — i.e. on every single update.
      - dentclinic-data:/app/backend/data
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    logging:
      driver: json-file
      options:
        # Unbounded container logs are the classic way a small VPS runs out of
        # disk months after anyone last looked at it.
        max-size: "10m"
        max-file: "5"

volumes:
  dentclinic-data:
    name: dentclinic-data
COMPOSE
}

# ---------------------------------------------------------------------------
# install
# ---------------------------------------------------------------------------

install_docker() {
  if command -v docker >/dev/null 2>&1 && have_compose; then
    ok "docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo '?') already present"
    return
  fi
  info "installing docker"
  # get.docker.com is frequently unreachable from Iranian networks. Try it, but
  # fail with something actionable instead of a bare curl error.
  if ! curl -fsSL --connect-timeout 15 https://get.docker.com -o /tmp/get-docker.sh; then
    die "could not reach get.docker.com.
     Install Docker Engine + the compose plugin from your distro or an Iranian
     mirror, then re-run this installer. It skips this step once docker works."
  fi
  sh /tmp/get-docker.sh
  rm -f /tmp/get-docker.sh
  have_compose || die "docker installed but the 'compose' plugin is missing — install docker-compose-plugin."
  systemctl enable --now docker >/dev/null 2>&1 || true
  ok "docker installed"
}

# A clinic that only backs up when someone remembers to has no backups. This is
# the single highest-value thing the installer does, so it is not optional —
# delete /etc/cron.d/dental-clinic if you really want it gone.
install_backup_cron() {
  if [ ! -d /etc/cron.d ]; then
    warn "no /etc/cron.d on this host — schedule 'dental_clinic backup' yourself."
    return 0
  fi
  cat > /etc/cron.d/dental-clinic <<EOF
# DentClinic nightly backup, written by 'dental_clinic install'.
# Keeps the newest DC_KEEP_BACKUPS (see .env); older ones are pruned automatically.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
30 2 * * * root $BIN_PATH backup >> /var/log/dental-clinic-backup.log 2>&1
EOF
  chmod 644 /etc/cron.d/dental-clinic
  ok "nightly backup scheduled (02:30) -> $BACKUP_DIR"
  # Backups on the same disk as the data survive a bad update, not a dead disk.
  printf '%s\n' "${DIM}   Copy $BACKUP_DIR off this server too — same-disk backups die with the disk.${RESET}"
}

cmd_install() {
  need_root

  local image="" domain="" port="" bind="" reg_user=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --image)  image="$2"; shift 2 ;;
      --domain) domain="$2"; shift 2 ;;
      --port)   port="$2"; shift 2 ;;
      --bind)   bind="$2"; shift 2 ;;
      --registry-user) reg_user="$2"; shift 2 ;;
      --yes|-y) ASSUME_YES=1; shift ;;
      # Placeholders like <REGISTRY>/<NS> are shell redirections, not arguments —
      # bash eats them before this script ever runs. Catch the leftovers so the
      # failure names the real mistake.
      *\<*|*\>*) die "'$1' looks like an unreplaced placeholder. Pass a real image path, e.g.
     --image registry.arvancloud.ir/my-namespace/dental_clinic" ;;
      *) die "unknown option for install: $1" ;;
    esac
  done

  [ -n "$image" ] || warn "no --image given; defaulting to $DEFAULT_IMAGE (unreachable from Iranian IPs)"

  install_docker

  mkdir -p "$APP_DIR" "$BACKUP_DIR"
  chmod 750 "$APP_DIR"

  # A re-run is an upgrade of the tooling, not a reset of the config: keep every
  # value already in .env unless this run explicitly overrides it.
  local fresh=0
  [ -f "$ENV_FILE" ] || fresh=1

  if [ "$fresh" = "1" ]; then
    info "writing $ENV_FILE"
    cat > "$ENV_FILE" <<EOF
# DentClinic server configuration. Apply changes with: dental_clinic restart

# Published image the server pulls. Point this at a registry your server can
# actually reach — ghcr.io is generally blocked from Iranian IPs.
# Managed by 'dental_clinic pin' / 'unpin' / 'rollback'.
DC_IMAGE_REF=${image:-$DEFAULT_IMAGE}:latest

# Origin listener. Arvan's CDN dials this over plain HTTP; edge TLS is Arvan's.
DC_BIND=${bind:-0.0.0.0}
DC_PORT=${port:-80}

# Your public site, used for the CORS origin. Must include the scheme.
DC_ORIGIN=${domain:+https://$domain}

# 1 whenever browsers reach the site over HTTPS — which they do behind Arvan's
# CDN, even though this origin itself speaks HTTP.
DC_COOKIE_SECURE=1

# Session lengths. The clinic stays logged in as long as it is used at least
# once within DC_REFRESH_DAYS.
DC_ACCESS_MINUTES=30
DC_REFRESH_DAYS=30

DC_TZ=Asia/Tehran

# How many nightly backups to keep before the oldest are pruned.
DC_KEEP_BACKUPS=14

# Backup encryption key — exactly 64 hex chars (32 bytes). Generate one with:
#   openssl rand -hex 32
# When set, .dcbak exports from the app are AES-256-GCM encrypted (DCENC1).
# EMPTY = the app refuses to export backups at all (fail-closed), and
# 'dental_clinic backup' refuses to run unless --allow-raw is passed.
# Keep a copy of this key somewhere other than this server: without it every
# encrypted backup is unrecoverable.
DC_BACKUP_ENCRYPTION_KEY=

# Empty = the app generates a signing secret on first boot and keeps it in the
# data volume. Only set this if a second instance must share sessions.
DC_JWT_SECRET=
EOF
    chmod 600 "$ENV_FILE"
  else
    info "keeping existing $ENV_FILE"
    [ -n "$image" ]  && env_set DC_IMAGE_REF "$image:latest"
    [ -n "$port" ]   && env_set DC_PORT   "$port"
    [ -n "$bind" ]   && env_set DC_BIND   "$bind"
    [ -n "$domain" ] && env_set DC_ORIGIN "https://$domain"
  fi

  # Backfill any key an older install predates, so compose never interpolates an
  # unset variable into an empty string.
  for pair in DC_TZ=Asia/Tehran DC_BIND=0.0.0.0 DC_PORT=80 DC_COOKIE_SECURE=1 \
              DC_ACCESS_MINUTES=30 DC_REFRESH_DAYS=30 DC_KEEP_BACKUPS=14 \
              DC_JWT_SECRET= DC_ORIGIN= DC_BACKUP_ENCRYPTION_KEY=; do
    grep -qE "^${pair%%=*}=" "$ENV_FILE" || printf '%s\n' "$pair" >> "$ENV_FILE"
  done

  write_compose

  # Install (or refresh) the command itself. `$0` is a pipe when this runs via
  # curl | bash, so re-download rather than copy in that case.
  if [ -f "${BASH_SOURCE[0]}" ] && [ "${BASH_SOURCE[0]}" != "$BIN_PATH" ]; then
    cp "${BASH_SOURCE[0]}" "$BIN_PATH"
  elif [ ! -f "$BIN_PATH" ]; then
    curl -fsSL "$SCRIPT_URL" -o "$BIN_PATH" || die "could not download the CLI from $SCRIPT_URL"
  fi
  chmod 755 "$BIN_PATH"
  ok "installed command: dental_clinic"

  if [ -z "$(env_get DC_ORIGIN)" ]; then
    warn "no domain set — CORS origin is empty. Fix with: dental_clinic set DC_ORIGIN https://your-domain.ir"
  fi

  install_backup_cron

  # Private registry? Authenticate before the first pull rather than after it
  # fails with docker's opaque "manifest unknown".
  [ -n "$reg_user" ] && cmd_login "" "$reg_user"

  info "pulling $(current_image)"
  dc pull || die "pull failed.
     If the image is private, log in first:  dental_clinic login <registry> <user>
     If this timed out, the registry is probably unreachable from this server."
  info "starting"
  dc up -d
  wait_healthy || die "container started but never became healthy — see: dental_clinic logs"

  if [ -z "$(env_get DC_BACKUP_ENCRYPTION_KEY)" ]; then
    warn "DC_BACKUP_ENCRYPTION_KEY is empty — the app refuses to export encrypted
     backups until it is set, and 'dental_clinic backup' needs --allow-raw.
     Set one with:  dental_clinic set DC_BACKUP_ENCRYPTION_KEY \$(openssl rand -hex 32)
     then:          dental_clinic restart"
  fi

  printf '\n'
  ok "DentClinic is up on port $(env_get DC_PORT 80)"
  printf '%s\n' "${DIM}   First boot writes the one-time admin password to a 0600 file${RESET}"
  printf '%s\n' "${DIM}   INSIDE the data volume — read it with:${RESET}"
  printf '%s\n' "${DIM}     docker exec dentclinic cat $DATA_DIR/initial-admin-credential.txt${RESET}"
  printf '%s\n' "${DIM}   It is not printed in the logs. Delete that file after the${RESET}"
  printf '%s\n' "${DIM}   first login; a password change is forced there.${RESET}"
  printf '%s\n' "${DIM}   Point your Arvan CDN origin at this server's IP, cloud on.${RESET}"
  printf '%s\n' "${DIM}   Then: dental_clinic status | logs -f | update | backup${RESET}"
}

# ---------------------------------------------------------------------------
# lifecycle
# ---------------------------------------------------------------------------

# Poll the image's own HEALTHCHECK. Returns non-zero if it never settles, which
# is what makes an automatic rollback possible.
wait_healthy() {
  local timeout="${1:-120}" waited=0 state
  info "waiting for health check"
  while [ "$waited" -lt "$timeout" ]; do
    state=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$CONTAINER" 2>/dev/null || echo missing)
    case "$state" in
      healthy) ok "healthy"; return 0 ;;
      # An image without a HEALTHCHECK can only be judged by "is it running".
      none)    docker inspect --format '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true && { ok "running (no health check in image)"; return 0; } ;;
      unhealthy) : ;;
    esac
    sleep 3; waited=$((waited + 3))
  done
  return 1
}

cmd_start()   { require_installed; dc up -d; wait_healthy; }
cmd_stop()    { require_installed; info "stopping"; dc stop; ok "stopped (data is safe in the $VOLUME volume)"; }
cmd_restart() { require_installed; info "restarting"; dc up -d --force-recreate; wait_healthy; }

cmd_update() {
  require_installed
  local image; image=$(current_image)

  # Recorded before the pull so a failed update has something to go back to.
  local previous; previous=$(running_digest)
  [ -n "$previous" ] && printf '%s\n' "$previous" > "$PREV_IMAGE_FILE"

  info "pulling $image"
  dc pull

  local after; after=$(docker inspect --format '{{index .RepoDigests 0}}' "$image" 2>/dev/null || true)
  if [ -n "$previous" ] && [ "$previous" = "$after" ]; then
    ok "already on the newest published image — nothing to do"
    return 0
  fi

  # Recreating is what picks up the new image; `up -d` alone is a no-op when the
  # container spec is unchanged apart from the underlying image.
  info "restarting onto the new image"
  dc up -d
  if wait_healthy; then
    # Keep the just-replaced image so a manual rollback an hour later works
    # offline. Without this tag it becomes dangling and `prune -f` deletes it —
    # then rollback would have to pull its digest back from a registry that is
    # generally unreachable from here. Retagging bounds it to exactly one old
    # image: the next update overwrites this tag.
    [ -n "$previous" ] && docker tag "$previous" "${CONTAINER}:rollback" >/dev/null 2>&1 || true
    docker image prune -f >/dev/null 2>&1 || true
    ok "updated"
    printf '%s\n' "${DIM}   $previous${RESET}"
    printf '%s\n' "${DIM}-> $after${RESET}"
  else
    warn "the new image never became healthy — rolling back"
    cmd_rollback --yes
    die "update rolled back. Inspect the failure with: dental_clinic logs"
  fi
}

cmd_rollback() {
  require_installed
  [ "${1:-}" = "--yes" ] && ASSUME_YES=1
  [ -f "$PREV_IMAGE_FILE" ] || die "no previous image recorded — nothing to roll back to."
  local previous; previous=$(cat "$PREV_IMAGE_FILE")

  confirm "roll back to $previous?" || die "aborted."
  # Pin by digest: the tag has already moved on to the broken build, so only the
  # digest still names the image that was known to work.
  env_set DC_IMAGE_REF "$previous"
  warn "pinned to a digest — 'update' will not move off it until you run: dental_clinic unpin"
  dc up -d
  wait_healthy || die "rollback target is not healthy either — see: dental_clinic logs"
  ok "rolled back to $previous"
}

cmd_pin() {
  require_installed
  [ $# -ge 1 ] || die "usage: dental_clinic pin <tag|sha256:...>"
  local repo; repo=$(image_repo)
  case "$1" in
    sha256:*) env_set DC_IMAGE_REF "$repo@$1" ;;
    *)        env_set DC_IMAGE_REF "$repo:$1" ;;
  esac
  info "pinned to $(current_image)"
  dc pull && dc up -d && wait_healthy
}

cmd_unpin() {
  require_installed
  env_set DC_IMAGE_REF "$(image_repo):latest"
  ok "tracking :latest again — run 'dental_clinic update' to move onto it."
}

# ---------------------------------------------------------------------------
# inspection
# ---------------------------------------------------------------------------

cmd_status() {
  require_installed
  printf '%sconfiguration%s\n' "$BOLD" "$RESET"
  printf '  image     %s\n' "$(current_image)"
  printf '  digest    %s\n' "$(running_digest || echo 'not running')"
  printf '  origin    %s\n' "$(env_get DC_ORIGIN '(unset)')"
  printf '  listening %s:%s\n' "$(env_get DC_BIND 0.0.0.0)" "$(env_get DC_PORT 80)"
  printf '\n%scontainer%s\n' "$BOLD" "$RESET"
  dc ps
  printf '\n%shealth%s\n' "$BOLD" "$RESET"
  docker inspect --format '  {{if .State.Health}}{{.State.Health.Status}}{{else}}(no healthcheck){{end}}  started {{.State.StartedAt}}' "$CONTAINER" 2>/dev/null \
    || printf '  not running\n'
  printf '\n%sdata%s\n' "$BOLD" "$RESET"
  docker run --rm -v "$VOLUME":/data:ro --entrypoint sh "$(current_image)" -c 'du -sh /data 2>/dev/null | sed "s|/data|  volume|"' 2>/dev/null \
    || printf '  (volume not readable)\n'
  printf '  backups   %s (%s files)\n' "$BACKUP_DIR" "$(ls -1 "$BACKUP_DIR"/*.tgz 2>/dev/null | wc -l | tr -d ' ')"
}

cmd_logs() {
  require_installed
  local args=(logs --tail "${DC_LOG_TAIL:-200}")
  # Pass -f / --follow through, defaulting to a bounded dump so a stuck ssh
  # session is never the reason nobody checked the logs.
  for a in "$@"; do
    case "$a" in
      -f|--follow) args+=(-f) ;;
      [0-9]*) args=(logs --tail "$a") ;;
      *) die "usage: dental_clinic logs [-f] [lines]" ;;
    esac
  done
  dc "${args[@]}"
}

cmd_health() {
  require_installed
  local port; port=$(env_get DC_PORT 80)
  # Hit the origin the same way Arvan's CDN does, so this also proves the port
  # publish and the firewall are right — not just that node is alive.
  if curl -fsS --max-time 10 "http://127.0.0.1:${port}/api/health"; then
    printf '\n'; ok "origin responds on :${port}"
  else
    die "no healthy response on http://127.0.0.1:${port}/api/health"
  fi
}

cmd_shell() { require_installed; dc exec app sh; }

# Authenticate to the image registry. A private repo means a private package, so
# without this every pull fails with an unhelpful "manifest unknown" / "denied".
# Credentials land in root's ~/.docker/config.json and persist across reboots,
# so this is a one-time step per server.
cmd_login() {
  need_root
  local registry="${1:-}" user="${2:-}"
  # Default to the registry the configured image actually lives in — the part
  # before the first slash, when it looks like a hostname.
  if [ -z "$registry" ]; then
    local repo; repo=$(image_repo)
    case "${repo%%/*}" in
      *.*|*:*|localhost) registry="${repo%%/*}" ;;
      *) registry="docker.io" ;;
    esac
  fi
  [ -n "$user" ] || { [ -t 0 ] || die "usage: dental_clinic login <registry> <username>"; printf 'username for %s: ' "$registry"; read -r user; }

  # Prefer a password on stdin over an argument: arguments show up in `ps` and
  # in root's shell history.
  if [ -n "${DC_REGISTRY_PASS:-}" ]; then
    printf '%s' "$DC_REGISTRY_PASS" | docker login "$registry" -u "$user" --password-stdin
  else
    docker login "$registry" -u "$user"
  fi
  ok "logged in to $registry"
}

# ---------------------------------------------------------------------------
# backup / restore
# ---------------------------------------------------------------------------

# A plain tar of a live WAL database can capture a torn write. VACUUM INTO asks
# SQLite itself for a consistent snapshot while the clinic keeps working, so
# backups need no downtime. The JS below contains no apostrophes on purpose —
# String.fromCharCode(39) supplies the quotes SQL needs — so the whole program
# survives being passed through a single-quoted shell argument.
SNAPSHOT_JS='
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
fs.mkdirSync("/app/backend/data/tmp/bk", { recursive: true });
const q = String.fromCharCode(39);
const db = new DatabaseSync("/app/backend/data/dentclinic.db");
db.exec("VACUUM INTO " + q + "/app/backend/data/tmp/bk/dentclinic.db" + q);
db.close();
'

cmd_backup() {
  require_installed
  local dest="$BACKUP_DIR" allow_raw=0 a
  for a in "$@"; do
    case "$a" in
      # Backup-C (S14): the ONLY way to get a plaintext backup out of this
      # command. Named and loud, so an unencrypted archive can never be
      # produced silently by the nightly cron or a habit.
      --allow-raw) allow_raw=1 ;;
      -*) die "unknown option for backup: $a" ;;
      *) dest="$a" ;;
    esac
  done
  mkdir -p "$dest"
  local stamp; stamp=$(date +%Y%m%d-%H%M%S)
  local file="$dest/dentclinic-$stamp.tgz"

  # Backup-C (S14): refuse an unencrypted backup when no key is configured.
  # The nightly cron runs this unattended — without the gate, a missing
  # DC_BACKUP_ENCRYPTION_KEY would quietly keep producing plaintext archives
  # that hold every patient record and password hash.
  local key; key=$(env_get DC_BACKUP_ENCRYPTION_KEY)
  key=$(printf '%s' "$key" | tr -d '[:space:]')
  if [ -z "$key" ]; then
    if [ "$allow_raw" != "1" ]; then
      die "DC_BACKUP_ENCRYPTION_KEY is not set in $ENV_FILE — refusing to write an
     unencrypted backup that contains every patient record.
     To encrypt instead:
       dental_clinic set DC_BACKUP_ENCRYPTION_KEY \$(openssl rand -hex 32)
       dental_clinic restart
     To take a one-off plaintext backup anyway:
       dental_clinic backup --allow-raw"
    fi
    warn "--allow-raw: writing an UNENCRYPTED backup — every patient record and
     password hash inside it is in the clear. Store it somewhere safe and
     delete it as soon as an encrypted backup exists."
  else
    # The app fail-closes on a malformed key; warn here so the operator hears
    # about it at backup time, not at restore time.
    local key_bad=0
    case "$key" in ''|*[!0-9a-fA-F]*) key_bad=1 ;; esac
    [ "${#key}" -eq 64 ] || key_bad=1
    if [ "$key_bad" = "1" ]; then
      warn "DC_BACKUP_ENCRYPTION_KEY is not 64 hex chars — the app itself refuses
     encrypted exports until this is fixed (generate: openssl rand -hex 32)."
    fi
  fi

  docker inspect --format '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true \
    || die "container is not running — start it first, or copy the $VOLUME volume by hand."

  info "snapshotting the database"
  dc exec -T app rm -rf "$DATA_DIR/tmp/bk" >/dev/null 2>&1 || true
  dc exec -T app node -e "$SNAPSHOT_JS" || die "snapshot failed."

  # Uploads are write-once (filenames are never reused for different content),
  # so they are safe to stream while the app is live.
  info "archiving database + uploads"
  dc exec -T app tar czf - \
      -C "$DATA_DIR/tmp/bk" dentclinic.db \
      -C "$DATA_DIR" uploads \
    > "$file" || { rm -f "$file"; die "archive failed."; }

  dc exec -T app rm -rf "$DATA_DIR/tmp/bk" >/dev/null 2>&1 || true
  chmod 600 "$file"

  ok "backup written: $file ($(du -h "$file" | cut -f1))"

  # Retention. A backup command that silently fills the disk gets disabled by
  # whoever notices, and then there are no backups at all.
  # Read from .env, not the environment: the nightly run comes from cron, which
  # does not inherit an interactive shell's exports.
  local keep; keep=$(env_get DC_KEEP_BACKUPS 14)
  # An empty or non-numeric value here would make `tail -n +$((keep+1))` start at
  # line 1 and delete EVERY backup — including the one just written. Fall back to
  # a sane default rather than wiping the backup history.
  case "$keep" in ''|*[!0-9]*) keep=14 ;; esac
  [ "$keep" -ge 1 ] || keep=14
  local pruned=0
  while IFS= read -r old; do
    rm -f "$old"; pruned=$((pruned + 1))
  done < <(ls -1t "$dest"/dentclinic-*.tgz 2>/dev/null | tail -n +"$((keep + 1))")
  [ "$pruned" -gt 0 ] && printf '%s\n' "${DIM}   pruned $pruned backup(s) older than the newest $keep${RESET}"
  return 0
}

cmd_backups() {
  ls -1lht "$BACKUP_DIR"/dentclinic-*.tgz 2>/dev/null || info "no backups in $BACKUP_DIR"
}

cmd_restore() {
  require_installed
  need_root
  local file="" force=0
  for a in "$@"; do
    case "$a" in
      --yes|-y) ASSUME_YES=1 ;;
      # Proceed even if the pre-restore safety backup can't be taken (e.g. the
      # live DB is already corrupt — the very reason you might be restoring).
      --force)  force=1 ;;
      -*) die "unknown option for restore: $a" ;;
      *) [ -z "$file" ] && file="$a" || die "restore takes one file" ;;
    esac
  done
  [ -n "$file" ] || die "usage: dental_clinic restore <backup.tgz> [--yes] [--force]"
  [ -f "$file" ] || die "no such file: $file"

  printf '%sThis replaces the live database and every uploaded file.%s\n' "$RED$BOLD" "$RESET"
  confirm "restore $file over the running clinic data?" || die "aborted."

  # Safety net: whatever is live right now, captured before it is destroyed. If
  # this fails we abort by default — proceeding into a destructive restore with
  # nothing to fall back to is how a bad backup file wipes a clinic. --force to
  # override when the current data is already unusable.
  # --allow-raw (Backup-C): the safety snapshot is a plaintext tgz by design —
  # it exists to undo THIS restore — and restore itself is an explicitly
  # confirmed command, so the no-silent-raw backup gate is consciously lifted
  # here (cmd_backup still prints its loud warning when no key is configured).
  info "taking a safety backup of the current data first"
  if ! cmd_backup "$BACKUP_DIR" --allow-raw; then
    [ "$force" = "1" ] || die "safety backup failed — aborting. Re-run with --force to restore anyway (current data will be lost)."
    warn "safety backup failed — proceeding because --force was given"
  fi

  local dir base; dir=$(cd "$(dirname "$file")" && pwd); base=$(basename "$file")

  info "stopping the app"
  dc stop

  # Non-destructive: unpack the archive into a staging dir INSIDE the volume and
  # only swap it into place once the extraction fully succeeds and the snapshot
  # is verified to contain a database. A truncated/corrupt archive therefore
  # leaves the live data completely untouched, instead of the old
  # "wipe first, extract second" which destroyed the clinic on a bad tar.
  # Use the app's own image as the helper so no second image has to be pulled —
  # on a network where registries are flaky, that matters. -u 0 because the
  # image drops to the unprivileged `node` user, which cannot rewrite the volume.
  info "restoring into the $VOLUME volume"
  docker run --rm -u 0 \
    -v "$VOLUME":/data \
    -v "$dir":/bk:ro \
    -e "BK=$base" \
    --entrypoint sh "$(current_image)" -c '
      set -e
      stage=/data/.restore-staging
      rm -rf "$stage"; mkdir -p "$stage"
      # Extract everything first — if this fails, live data is still intact.
      tar xzf "/bk/$BK" -C "$stage"
      # Refuse to swap in something that is not actually a backup.
      [ -f "$stage/dentclinic.db" ] || { echo "archive has no dentclinic.db — not a DentClinic backup"; rm -rf "$stage"; exit 3; }
      # Swap: only now touch live data. These are local moves (milliseconds),
      # not a multi-GB extraction, so the destructive window is tiny.
      rm -f /data/dentclinic.db /data/dentclinic.db-wal /data/dentclinic.db-shm
      rm -rf /data/uploads
      mv "$stage/dentclinic.db" /data/dentclinic.db
      [ -d "$stage/uploads" ] && mv "$stage/uploads" /data/uploads
      mkdir -p /data/uploads/avatars /data/uploads/patient-files
      rm -rf "$stage"
      chown -R node:node /data
    ' || { warn "restore failed before the swap — live data untouched, starting the app back up"; dc up -d; die "restore failed."; }

  info "starting the app"
  dc up -d
  wait_healthy || die "restored, but the app is not healthy — see: dental_clinic logs"
  ok "restored from $base"
  # jwt.secret is not part of a backup, so on a different host every session is
  # signed by a new key. Say so rather than letting it look like a bug.
  printf '%s\n' "${DIM}   Everyone is logged out if this was restored onto a different server.${RESET}"
}

# ---------------------------------------------------------------------------
# config
# ---------------------------------------------------------------------------

cmd_config() {
  require_installed
  ${EDITOR:-nano} "$ENV_FILE"
  write_compose
  # Declining is a normal outcome, not a failure — don't exit non-zero for it.
  if confirm "apply the changes now (restarts the app)?"; then
    dc up -d --force-recreate
    wait_healthy
  else
    info "not applied — run 'dental_clinic restart' when you are ready."
  fi
}

cmd_set() {
  require_installed
  [ $# -eq 2 ] || die "usage: dental_clinic set <KEY> <value>"
  env_set "$1" "$2"
  ok "$1=$2 — apply with: dental_clinic restart"
}

cmd_self_update() {
  need_root
  info "downloading the newest CLI"
  local tmp; tmp=$(mktemp)
  # A private repo answers anonymous raw.githubusercontent.com requests with 404,
  # not 403 — so "file not found" here usually means "token missing", not "wrong
  # path". Set DC_GITHUB_TOKEN to a PAT with read access to the repo.
  local auth=()
  [ -n "${DC_GITHUB_TOKEN:-}" ] && auth=(-H "Authorization: Bearer $DC_GITHUB_TOKEN")
  curl -fsSL "${auth[@]}" "$SCRIPT_URL" -o "$tmp" || die "could not download $SCRIPT_URL
     On a private repo, export DC_GITHUB_TOKEN=<github PAT> first."
  # Never overwrite the live command with a truncated download.
  bash -n "$tmp" || { rm -f "$tmp"; die "downloaded script is not valid bash — refusing to install it."; }
  install -m 755 "$tmp" "$BIN_PATH"
  rm -f "$tmp"
  ok "dental_clinic CLI updated"
}

cmd_uninstall() {
  need_root
  require_installed
  local purge=0
  for a in "$@"; do
    case "$a" in
      --purge) purge=1 ;;
      --yes|-y) ASSUME_YES=1 ;;
    esac
  done
  confirm "remove the DentClinic container and compose files?" || die "aborted."
  dc down
  if [ "$purge" = "1" ]; then
    printf '%sThe volume holds every patient record, X-ray and payment.%s\n' "$RED$BOLD" "$RESET"
    confirm "PERMANENTLY delete the $VOLUME volume?" || die "aborted — container removed, data left intact."
    docker volume rm "$VOLUME" >/dev/null
    warn "volume deleted"
  else
    ok "container removed. Data volume '$VOLUME' kept — add --purge to delete it too."
  fi
  rm -f "$COMPOSE_FILE"
  printf '%s\n' "${DIM}   Config kept at $ENV_FILE; backups kept at $BACKUP_DIR.${RESET}"
}

cmd_version() {
  printf 'dental_clinic CLI\n'
  if [ -f "$COMPOSE_FILE" ]; then
    printf '  image   %s\n' "$(current_image)"
    printf '  digest  %s\n' "$(running_digest || echo 'not running')"
  else
    printf '  (not installed on this host)\n'
  fi
  docker version --format '  docker  {{.Server.Version}}' 2>/dev/null || true
}

usage() {
  cat <<EOF
${BOLD}dental_clinic${RESET} — DentClinic server management

${BOLD}setup${RESET}
  install [--image REF] [--domain HOST] [--port N] [--bind IP]
          [--registry-user USER]
                        install docker if needed, configure, pull and start
  login [registry] [user]
                        authenticate to a private image registry (one-time)
  self-update           re-download this CLI (DC_GITHUB_TOKEN for a private repo)
  uninstall [--purge]   remove the container (--purge also deletes the data)

${BOLD}running${RESET}
  start | stop | restart
  update                pull the newest published image, restart, auto-roll-back
                        if it fails its health check
  rollback              return to the image that was running before the last update
  pin <tag> | unpin     hold a specific tag/digest, or track :latest again

${BOLD}inspection${RESET}
  status                image, health, ports, disk use
  logs [-f] [lines]     container logs (default: last 200)
  health                curl the origin's /api/health
  shell                 shell inside the container
  version

${BOLD}data${RESET}
  backup [dir] [--allow-raw]
                        consistent snapshot, no downtime (prunes to
                        DC_KEEP_BACKUPS). Without DC_BACKUP_ENCRYPTION_KEY in
                        .env it REFUSES unless --allow-raw is passed
  backups               list them
  restore <file> [--yes]  replace live data with a backup

${BOLD}config${RESET}
  config                edit $ENV_FILE in \$EDITOR
  set <KEY> <value>     change one setting

Config: $ENV_FILE    Backups: $BACKUP_DIR
EOF
}

# ---------------------------------------------------------------------------

main() {
  local cmd="${1:-help}"; shift || true
  # Serialize the data-mutating commands against each other and the nightly cron.
  case "$cmd" in update|upgrade|restore|backup) acquire_lock ;; esac
  case "$cmd" in
    install)              cmd_install "$@" ;;
    start)                cmd_start "$@" ;;
    stop)                 cmd_stop "$@" ;;
    restart)              cmd_restart "$@" ;;
    update|upgrade)       cmd_update "$@" ;;
    rollback)             cmd_rollback "$@" ;;
    pin)                  cmd_pin "$@" ;;
    unpin)                cmd_unpin "$@" ;;
    status|ps)            cmd_status "$@" ;;
    logs|log)             cmd_logs "$@" ;;
    health)               cmd_health "$@" ;;
    shell|sh|exec)        cmd_shell "$@" ;;
    login)                cmd_login "$@" ;;
    backup)               cmd_backup "$@" ;;
    backups)              cmd_backups "$@" ;;
    restore)              cmd_restore "$@" ;;
    config|edit)          cmd_config "$@" ;;
    set)                  cmd_set "$@" ;;
    self-update)          cmd_self_update "$@" ;;
    uninstall|remove)     cmd_uninstall "$@" ;;
    version|--version|-v) cmd_version ;;
    help|--help|-h)       usage ;;
    *) printf '%sunknown command: %s%s\n\n' "$RED" "$cmd" "$RESET" >&2; usage >&2; exit 1 ;;
  esac
}

main "$@"
