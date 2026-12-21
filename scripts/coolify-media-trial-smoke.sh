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
    "CONDUIT_BOOTSTRAP_MODE": "first-user",
    "STREAMSPACE_SMOKE_ID": __import__("os").environ.get("STREAMSPACE_SMOKE_ID", "local"),
    "STREAMSPACE_SMOKE_EMAIL": "smoke-" + secrets.token_hex(8) + "@example.test",
    "STREAMSPACE_SMOKE_PASSWORD": secrets.token_urlsafe(24),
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

set -a
source "$env_file"
set +a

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
authenticated_profile_smoke() {
  local auth_mode="$1"
  compose exec -T -e "STREAMSPACE_SMOKE_AUTH=$auth_mode" -e "STREAMSPACE_SMOKE_EMAIL=$STREAMSPACE_SMOKE_EMAIL" -e "STREAMSPACE_SMOKE_PASSWORD=$STREAMSPACE_SMOKE_PASSWORD" server node --input-type=module - <<'NODE'
import { randomBytes } from "node:crypto"

const base = "http://web:8080"
const origin = "https://streamspace.invalid"
const email = process.env.STREAMSPACE_SMOKE_EMAIL
const password = process.env.STREAMSPACE_SMOKE_PASSWORD
const authMode = process.env.STREAMSPACE_SMOKE_AUTH

async function request(path, options = {}) {
  return fetch(new URL(path, base), {
    ...options,
    headers: {
      Origin: origin,
      ...(options.headers ?? {}),
    },
  })
}
function expectStatus(response, status, label) {
  if (response.status !== status) throw new Error(`${label}: expected ${status}, got ${response.status}`)
}
function parseCookie(response) {
  const cookies = response.headers.getSetCookie().map((value) => value.split(";", 1)[0])
  if (!cookies.length) throw new Error("Owner signup did not return a session cookie")
  return cookies.join("; ")
}

const authPath = authMode === "signup" ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email"
const authBody = authMode === "signup" ? { name: "Disposable Smoke Owner", email, password } : { email, password }
const authResponse = await request(authPath, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(authBody),
})
if (authResponse.status !== 200) throw new Error("Synthetic owner auth failed with status " + authResponse.status)
const cookie = parseCookie(authResponse)

let profileId
if (authMode === "signup") {
  const householdResponse = await request("/v1/households", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ name: "Disposable Smoke Home", profileName: "Synthetic Profile" }),
  })
  expectStatus(householdResponse, 201, "Authenticated household/profile creation")
  const created = await householdResponse.json()
  profileId = created.profile?.id
} else {
  const bootstrapResponse = await request("/v1/bootstrap", { headers: { cookie } })
  expectStatus(bootstrapResponse, 200, "Authenticated bootstrap after owner login")
  const bootstrap = await bootstrapResponse.json()
  profileId = bootstrap.households?.[0]?.profiles?.[0]?.id
}
if (typeof profileId !== "string") throw new Error("Synthetic profile could not be resolved")

for (const [path, label] of [
  ["/v1/bootstrap", "authenticated bootstrap"],
  [`/v1/profiles/${profileId}/library`, "authenticated saved Library"],
  [`/v1/profiles/${profileId}/addons`, "authenticated Streaming add-on list"],
]) {
  const response = await request(path, { headers: { cookie } })
  expectStatus(response, 200, label)
}

for (const [path, options, label] of [
  [`/v1/profiles/${profileId}/jellyfin/library`, { headers: { cookie } }, "Jellyfin Library route"],
  [`/v1/profiles/${profileId}/seerr/search?q=synthetic`, { headers: { cookie } }, "Seerr search route"],
  [`/v1/profiles/${profileId}/seerr/requests`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ mediaId: 1, mediaType: "movie" }),
  }, "Seerr request write route"],
]) {
  const response = await request(path, options)
  expectStatus(response, 404, label + " is intentionally not wired")
}
console.log("Synthetic authenticated owner/profile, saved Library and Streaming APIs passed; optional Jellyfin/Seerr APIs and Seerr writes are not registered.")
NODE
}

compose exec -T server wget --quiet --tries=1 --spider http://127.0.0.1:3000/health
authenticated_profile_smoke signup
echo "Authenticated synthetic profile and ordinary Library/Streaming paths passed with optional services present."

compose stop jellyfin seerr sonarr radarr
compose exec -T server wget --quiet --tries=1 --spider http://127.0.0.1:3000/health
authenticated_profile_smoke signin
echo "Authenticated core profile, saved Library and Streaming APIs remained usable while optional services were stopped."

compose up --detach jellyfin seerr sonarr radarr
for service in jellyfin seerr sonarr radarr; do
  wait_running "$service"
done
compose exec -T server wget --quiet --tries=1 --spider http://127.0.0.1:3000/health
authenticated_profile_smoke signin
echo "Optional containers restarted and the authenticated core paths remained usable."
