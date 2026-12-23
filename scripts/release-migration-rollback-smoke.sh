#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

: "${GITHUB_RUN_ID:?expected an isolated GitHub Actions run ID}"
: "${EXPECTED_RELEASE_SHA:?set the exact release baseline SHA}"

release_sha="$(git rev-parse refs/remotes/origin/release)"
test "$release_sha" = "$EXPECTED_RELEASE_SHA" || {
  echo "Release baseline moved; refusing to rehearse a different migration base." >&2
  exit 1
}

suffix="${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT:-1}"
network="streamspace-migration-${suffix}"
postgres="streamspace-migration-postgres-${suffix}"
prior="streamspace-migration-prior-${suffix}"
candidate="streamspace-migration-candidate-${suffix}"
prior_image="streamspace-migration-prior:${suffix}"
candidate_image="streamspace-migration-candidate:${suffix}"
work="${RUNNER_TEMP:-/tmp}/streamspace-migration-${suffix}"
mkdir -m 700 -p "$work/release"

cleanup() {
  docker rm -fv "$candidate" "$prior" "$postgres" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

git archive "$release_sha" | tar -x -C "$work/release"

echo "Building the prior release server and candidate server without publishing images."
docker build --target server --tag "$prior_image" "$work/release" >/dev/null
docker build --target server --tag "$candidate_image" . >/dev/null

docker network create --internal "$network" >/dev/null
database_password="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"
docker run --rm --detach \
  --name "$postgres" \
  --network "$network" \
  --network-alias postgres \
  --env POSTGRES_USER=conduit \
  --env POSTGRES_DB=conduit \
  --env "POSTGRES_PASSWORD=$database_password" \
  --health-cmd 'pg_isready -U conduit -d conduit' \
  --health-interval 2s \
  --health-timeout 2s \
  --health-retries 45 \
  postgres:17-alpine >/dev/null

wait_postgres() {
  for _ in $(seq 1 90); do
    state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$postgres" 2>/dev/null || true)"
    [[ "$state" == healthy ]] && return 0
    sleep 2
  done
  echo "Disposable PostgreSQL 17 did not become healthy." >&2
  return 1
}

start_app() {
  local name="$1"
  local image="$2"
  docker run --detach \
    --name "$name" \
    --network "$network" \
    --env "DATABASE_URL=postgresql://conduit:${database_password}@postgres:5432/conduit" \
    --env BETTER_AUTH_SECRET=synthetic-migration-smoke-secret-0123456789abcdef \
    --env ADDON_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
    --env BETTER_AUTH_URL=https://migration-smoke.invalid \
    --env WEB_ORIGIN=https://migration-smoke.invalid \
    --env CONDUIT_BOOTSTRAP_MODE=manual \
    --env CONDUIT_BOOTSTRAP_TOKEN= \
    --env CONDUIT_UPDATE_TRACK=stable \
    --env CONDUIT_UPDATE_CHECKS=false \
    --env TRUST_PROXY=true \
    --env PORT=3000 \
    "$image" >/dev/null

  for _ in $(seq 1 90); do
    if docker exec "$name" node --input-type=module -e \
      'const response = await fetch("http://127.0.0.1:3000/health"); if (!response.ok) process.exit(1)' \
      >/dev/null 2>&1; then
      return 0
    fi
    running="$(docker inspect --format '{{.State.Running}}' "$name" 2>/dev/null || true)"
    [[ "$running" == true ]] || break
    sleep 2
  done
  echo "A disposable Streamspace server failed its local health check." >&2
  docker inspect --format 'Disposable server state: {{.State.Status}} (exit {{.State.ExitCode}})' "$name" >&2 || true
  docker logs --tail 40 "$name" 2>&1 \
    | sed -E \
        -e 's#(postgres(ql)?://[^:/@]+:)[^@]+@#\1[redacted]@#g' \
        -e 's#(BETTER_AUTH_SECRET|ADDON_ENCRYPTION_KEY|CONDUIT_BOOTSTRAP_TOKEN|POSTGRES_PASSWORD)[=:][^[:space:]]+#\1=[redacted]#g' \
    | tail -n 40 >&2
  return 1
}

wait_postgres
echo "Starting the exact release server on an empty disposable PostgreSQL 17 database."
start_app "$prior" "$prior_image"

docker exec -i "$postgres" psql -U conduit -d conduit -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
INSERT INTO "user" (id, name, email) VALUES
  ('migration-smoke-owner', 'Migration Smoke Owner', 'migration-smoke@example.test');
INSERT INTO household (id, name) VALUES
  ('10000000-0000-4000-8000-000000000001', 'Migration Smoke Household');
INSERT INTO household_member (household_id, user_id, role) VALUES
  ('10000000-0000-4000-8000-000000000001', 'migration-smoke-owner', 'owner');
INSERT INTO profile (id, household_id, name) VALUES
  ('10000000-0000-4000-8000-000000000002',
   '10000000-0000-4000-8000-000000000001', 'Migration Smoke Profile');
INSERT INTO library_item (profile_id, media_type, media_id, name) VALUES
  ('10000000-0000-4000-8000-000000000002', 'movie', 'synthetic:migration-title', 'Migration Smoke Title');
INSERT INTO watch_progress
  (profile_id, video_id, media_type, media_id, name, position_ms, duration_ms, continue_watching)
VALUES
  ('10000000-0000-4000-8000-000000000002', 'synthetic:migration-title', 'movie',
   'synthetic:migration-title', 'Migration Smoke Title', 12000, 60000, true);
SQL

docker rm -f "$prior" >/dev/null
echo "Starting the candidate server; its normal startup applies candidate migrations."
start_app "$candidate" "$candidate_image"

preserved="$(docker exec "$postgres" psql -U conduit -d conduit -Atc \
  "SELECT (SELECT count(*) = 1 FROM \"user\" WHERE id='migration-smoke-owner') AND (SELECT count(*) = 1 FROM profile WHERE id='10000000-0000-4000-8000-000000000002') AND (SELECT count(*) = 1 FROM library_item WHERE media_id='synthetic:migration-title') AND (SELECT count(*) = 1 FROM watch_progress WHERE video_id='synthetic:migration-title' AND position_ms=12000) AND (to_regclass('public.seerr_profile_session') IS NOT NULL)")"
test "$preserved" = t || {
  echo "Candidate migration did not preserve existing profile/library/progress or create the expected optional table." >&2
  exit 1
}

docker exec -i "$postgres" psql -U conduit -d conduit -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
INSERT INTO seerr_profile_session
  (profile_id, seerr_user_id, session_cookie_encrypted, expires_at)
VALUES
  ('10000000-0000-4000-8000-000000000002', 'synthetic-seerr-user', 'synthetic-ciphertext', now() + interval '1 hour');
SQL

docker rm -f "$candidate" >/dev/null
echo "Restarting the prior release server against the candidate-migrated database."
start_app "$prior" "$prior_image"

rollback_ok="$(docker exec "$postgres" psql -U conduit -d conduit -Atc \
  "SELECT (SELECT count(*) = 1 FROM \"user\" WHERE id='migration-smoke-owner') AND (SELECT count(*) = 1 FROM profile WHERE id='10000000-0000-4000-8000-000000000002') AND (SELECT count(*) = 1 FROM library_item WHERE media_id='synthetic:migration-title') AND (SELECT count(*) = 1 FROM watch_progress WHERE video_id='synthetic:migration-title' AND position_ms=12000) AND (SELECT count(*) = 1 FROM seerr_profile_session WHERE profile_id='10000000-0000-4000-8000-000000000002')")"
test "$rollback_ok" = t || {
  echo "Prior release app did not start cleanly or representative data changed after rollback." >&2
  exit 1
}

echo "PASS: release-to-candidate migration on disposable PostgreSQL 17 preserved synthetic user, profile, library and watch progress; prior release server restarted successfully against the migrated schema."
