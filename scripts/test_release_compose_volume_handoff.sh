#!/usr/bin/env bash
set -euo pipefail

baseline="${1:-compose.yaml}"
test -f "$baseline"
tmp="$(mktemp -d)"
project="streamspace-review-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-1}"
other_project="${project}-other"
export POSTGRES_PASSWORD="$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
export BETTER_AUTH_SECRET="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
export ADDON_ENCRYPTION_KEY="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
export CONDUIT_URL="https://volume-review.example.invalid"
export CONDUIT_BOOTSTRAP_MODE="manual"

compose() {
  local name="$1" file="$2"
  shift 2
  docker compose --project-name "$name" --env-file /dev/null -f "$file" "$@"
}

cleanup() {
  compose "$project" "$baseline" down --volumes --remove-orphans >/dev/null 2>&1 || true
  if [[ -f "$tmp/other-project.yaml" ]]; then
    compose "$other_project" "$tmp/other-project.yaml" down --volumes --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

wait_for_postgres() {
  local name="$1" file="$2"
  for _ in $(seq 1 60); do
    if compose "$name" "$file" exec -T postgres pg_isready -U conduit -d conduit >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  echo "Disposable Postgres did not become ready."
  return 1
}

volume_for() {
  local name="$1" file="$2" id
  id="$(compose "$name" "$file" ps -q postgres)"
  test -n "$id"
  docker inspect -f '{{range .Mounts}}{{if and (eq .Destination "/var/lib/postgresql/data") (eq .Type "volume")}}{{.Name}}{{end}}{{end}}' "$id"
}

sql() {
  local name="$1" file="$2" statement="$3"
  compose "$name" "$file" exec -T postgres psql -U conduit -d conduit -v ON_ERROR_STOP=1 -tAc "$statement"
}

compose "$project" "$baseline" up -d --wait --wait-timeout 60 postgres
wait_for_postgres "$project" "$baseline"
baseline_id="$(compose "$project" "$baseline" ps -q postgres)"
baseline_volume="$(volume_for "$project" "$baseline")"
test -n "$baseline_volume"

python3 scripts/preflight_coolify_volume_handoff.py \
  --current-container "$baseline_id" \
  --candidate "$baseline"

marker="synthetic-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-1}"
sql "$project" "$baseline" "CREATE TABLE volume_handoff_probe (marker text PRIMARY KEY)"
sql "$project" "$baseline" "INSERT INTO volume_handoff_probe (marker) VALUES ('$marker')"

cat >"$tmp/same-volume-candidate.yaml" <<YAML
services:
  postgres:
    image: postgres:17-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: conduit
      POSTGRES_USER: conduit
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set disposable password}
    volumes:
      - streamspace-postgres:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U conduit -d conduit"]
      interval: 5s
      timeout: 3s
      retries: 10
volumes:
  streamspace-postgres:
    name: "$baseline_volume"
YAML

python3 scripts/preflight_coolify_volume_handoff.py \
  --current-container "$baseline_id" \
  --candidate "$tmp/same-volume-candidate.yaml"
compose "$project" "$baseline" stop postgres
compose "$project" "$tmp/same-volume-candidate.yaml" up -d --wait --wait-timeout 60 postgres
wait_for_postgres "$project" "$tmp/same-volume-candidate.yaml"
candidate_id="$(compose "$project" "$tmp/same-volume-candidate.yaml" ps -q postgres)"
test "$(volume_for "$project" "$tmp/same-volume-candidate.yaml")" = "$baseline_volume"
test "$(sql "$project" "$tmp/same-volume-candidate.yaml" "SELECT marker FROM volume_handoff_probe")" = "$marker"

cat >"$tmp/other-project.yaml" <<YAML
services:
  postgres:
    image: postgres:17-alpine
    environment:
      POSTGRES_DB: conduit
      POSTGRES_USER: conduit
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set disposable password}
    volumes:
      - other-data:/var/lib/postgresql/data
volumes:
  other-data:
YAML

compose "$other_project" "$tmp/other-project.yaml" up -d --wait --wait-timeout 60 postgres
wait_for_postgres "$other_project" "$tmp/other-project.yaml"
other_volume="$(volume_for "$other_project" "$tmp/other-project.yaml")"
test -n "$other_volume"
cat >"$tmp/wrong-project-candidate.yaml" <<YAML
services:
  postgres:
    image: postgres:17-alpine
    environment:
      POSTGRES_DB: conduit
      POSTGRES_USER: conduit
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set disposable password}
    volumes:
      - streamspace-postgres:/var/lib/postgresql/data
volumes:
  streamspace-postgres:
    name: "$other_volume"
YAML
refusal="$tmp/refusal.txt"
if python3 scripts/preflight_coolify_volume_handoff.py \
  --current-container "$candidate_id" \
  --candidate "$tmp/wrong-project-candidate.yaml" >"$refusal" 2>&1; then
  echo "Preflight unexpectedly accepted the other project's existing Postgres volume."
  exit 1
fi
grep -q "different Postgres volume" "$refusal"

compose "$project" "$tmp/same-volume-candidate.yaml" stop postgres
compose "$project" "$baseline" up -d --wait --wait-timeout 60 postgres
wait_for_postgres "$project" "$baseline"
test "$(volume_for "$project" "$baseline")" = "$baseline_volume"
test "$(sql "$project" "$baseline" "SELECT marker FROM volume_handoff_probe")" = "$marker"

echo "PASS: release baseline Compose marker survived a same-project volume handoff and rollback."
echo "PASS: preflight refused a candidate pointing at a separate project's existing volume."
