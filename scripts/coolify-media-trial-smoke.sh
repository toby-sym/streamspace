#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

compose_file="${COMPOSE_FILE:-compose.coolify.media-trial.yaml}"
: "${STREAMSPACE_SMOKE_ID:?set a unique disposable smoke ID}"
[[ "$STREAMSPACE_SMOKE_ID" =~ ^[A-Za-z0-9_.-]+$ ]]
project="streamspace-media-trial-${STREAMSPACE_SMOKE_ID}"
runtime_dir="${RUNNER_TEMP:-/tmp}/streamspace-media-trial-${STREAMSPACE_SMOKE_ID}"
env_file="$runtime_dir/compose.env"
media_dir="$runtime_dir/media"

mkdir -p "$runtime_dir" "$media_dir"
cleanup() {
  docker compose --project-name "$project" --env-file "$env_file" -f "$compose_file" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$runtime_dir"
}
trap cleanup EXIT

python3 - "$env_file" "$media_dir" <<'PY'
import secrets
import sys

env_file, media_dir = sys.argv[1:]
values = {
    "POSTGRES_PASSWORD": secrets.token_hex(24),
    "BETTER_AUTH_SECRET": secrets.token_hex(32),
    "ADDON_ENCRYPTION_KEY": secrets.token_hex(32),
    "CONDUIT_URL": "https://streamspace.invalid",
    "CONDUIT_BOOTSTRAP_MODE": "manual",
    "CONDUIT_UPDATE_TRACK": "stable",
    "STREAMSPACE_MEDIA_ROOT": media_dir,
    "STREAMSPACE_MEDIA_UID": "1000",
    "STREAMSPACE_MEDIA_GID": "1000",
    "TZ": "Etc/UTC",
}
with open(env_file, "w", encoding="utf-8") as handle:
    for key, value in values.items():
        handle.write(f"{key}={value}\n")
PY

compose() {
  docker compose --project-name "$project" --env-file "$env_file" -f "$compose_file" "$@"
}

echo "Validating disposable media-trial Compose topology."
compose config --quiet

echo "Starting app, database, and pinned private media services."
compose up --detach --build --remove-orphans

wait_healthy() {
  local service="$1"
  local tries=60
  while (( tries > 0 )); do
    local id state
    id="$(compose ps --quiet "$service")"
    state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || true)"
    [[ "$state" == healthy ]] && return 0
    sleep 2
    ((tries-=1))
  done
  echo "$service did not become healthy in the bounded wait." >&2
  return 1
}

wait_running() {
  local service="$1"
  local tries=60
  while (( tries > 0 )); do
    local id state
    id="$(compose ps --quiet "$service")"
    state="$(docker inspect --format '{{.State.Status}}' "$id" 2>/dev/null || true)"
    [[ "$state" == running ]] && return 0
    sleep 2
    ((tries-=1))
  done
  echo "$service did not start in the bounded wait." >&2
  return 1
}

wait_healthy postgres
wait_healthy server
for service in jellyfin seerr sonarr radarr; do
  wait_running "$service"
done
compose exec -T server wget --quiet --tries=1 --spider http://127.0.0.1:3000/health
compose exec -T web wget --quiet --tries=1 --spider http://127.0.0.1:8080/
echo "Postgres, API health, and web entry point passed with optional services present."

compose stop jellyfin seerr sonarr radarr
compose exec -T server wget --quiet --tries=1 --spider http://127.0.0.1:3000/health
compose exec -T web wget --quiet --tries=1 --spider http://127.0.0.1:8080/
echo "API and web entry point remained available after all optional media services stopped."
