#!/usr/bin/env bash
set -euo pipefail
set +x

run_tag="${GITHUB_RUN_ID:-local}"
project="streamspace-backup-review-${run_tag}-${RANDOM}-$$"
source_volume="${project}-source"
restore_volume="${project}-restore"
source_container="${project}-source-postgres"
restore_container="${project}-restore-postgres"
tmp="$(mktemp -d)"
source_created=0
restore_created=0

cleanup() {
  local exit_code=$?
  if [[ "$exit_code" != "0" ]]; then
    for container in "$source_container" "$restore_container"; do
      if docker inspect "$container" >/dev/null 2>&1; then
        echo "Disposable PostgreSQL diagnostic: $container"
        docker inspect --format 'state={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}' "$container" || true
        docker logs --tail 30 "$container" 2>&1 || true
      fi
    done
  fi
  docker rm -f "$source_container" "$restore_container" >/dev/null 2>&1 || true
  if [[ "$source_created" == "1" ]]; then docker volume rm "$source_volume" >/dev/null 2>&1 || true; fi
  if [[ "$restore_created" == "1" ]]; then docker volume rm "$restore_volume" >/dev/null 2>&1 || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT

for volume in "$source_volume" "$restore_volume"; do
  if docker volume inspect "$volume" >/dev/null 2>&1; then
    echo "Refusing to reuse an existing disposable volume."
    exit 1
  fi
done
docker volume create "$source_volume" >/dev/null
source_created=1
docker volume create "$restore_volume" >/dev/null
restore_created=1

password="$(openssl rand -hex 32)"
start_postgres() {
  local container="$1"
  local volume="$2"
  docker run --detach --name "$container" \
    --publish 127.0.0.1::5432 \
    --mount "type=volume,source=$volume,target=/var/lib/postgresql/data" \
    --env POSTGRES_USER=conduit \
    --env POSTGRES_DB=conduit \
    --env "POSTGRES_PASSWORD=$password" \
    postgres:17-alpine >/dev/null
}

wait_for_postgres() {
  local container="$1"
  for attempt in $(seq 1 60); do
    # pg_isready can report ready while the official image's temporary init
    # server is accepting connections, before POSTGRES_DB has been created.
    if docker exec "$container" psql -X -U conduit -d conduit -Atqc 'SELECT 1' 2>/dev/null | grep -qx '1'; then
      return 0
    fi
    sleep 1
  done
  echo "Disposable PostgreSQL did not become ready."
  return 1
}

volume_name() {
  docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$1"
}

start_postgres "$source_container" "$source_volume"
wait_for_postgres "$source_container"
source_port="$(docker port "$source_container" 5432/tcp | sed 's/.*://')"
export DATABASE_URL="postgresql://conduit:$password@127.0.0.1:$source_port/conduit"
pnpm --filter @conduit/server db:migrate
unset DATABASE_URL

docker exec -i "$source_container" psql -X -U conduit -d conduit -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO household (id, name)
VALUES ('70000000-0000-4000-8000-000000000001', 'Backup rehearsal household');
INSERT INTO profile (id, household_id, name)
VALUES (
  '70000000-0000-4000-8000-000000000002',
  '70000000-0000-4000-8000-000000000001',
  'Backup rehearsal profile'
);
INSERT INTO library_item (profile_id, media_type, media_id, name)
VALUES (
  '70000000-0000-4000-8000-000000000002',
  'movie',
  'backup-rehearsal-title',
  'Synthetic Saved Title'
);
INSERT INTO watch_progress (
  profile_id, video_id, media_type, media_id, name, position_ms, duration_ms, continue_watching
)
VALUES (
  '70000000-0000-4000-8000-000000000002',
  'backup-rehearsal-video',
  'movie',
  'backup-rehearsal-title',
  'Synthetic Saved Title',
  42000,
  100000,
  true
);
SQL

echo "Creating source database backup."
docker exec "$source_container" pg_dump -U conduit -d conduit --format=custom > "$tmp/streamspace-db.dump"
test -s "$tmp/streamspace-db.dump"

start_postgres "$restore_container" "$restore_volume"
wait_for_postgres "$restore_container"
test "$(volume_name "$source_container")" = "$source_volume"
test "$(volume_name "$restore_container")" = "$restore_volume"
test "$source_volume" != "$restore_volume"

printf 'not a PostgreSQL custom archive\n' > "$tmp/invalid.dump"
if docker exec -i "$restore_container" pg_restore -U conduit -d conduit --clean --if-exists --no-owner \
  < "$tmp/invalid.dump" >/dev/null 2>&1; then
  echo "Invalid backup was unexpectedly accepted."
  exit 1
fi
empty_table_count="$(docker exec "$restore_container" psql -X -U conduit -d conduit -Atc \
  "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('household', 'profile', 'library_item', 'watch_progress')")"
test "$empty_table_count" = "0"

docker exec -i "$restore_container" pg_restore -U conduit -d conduit --clean --if-exists --no-owner \
  < "$tmp/streamspace-db.dump"

docker exec -i "$source_container" psql -X -U conduit -d conduit -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO library_item (profile_id, media_type, media_id, name)
VALUES (
  '70000000-0000-4000-8000-000000000002',
  'movie',
  'written-after-backup',
  'Post-backup source-only record'
);
SQL

restore_port="$(docker port "$restore_container" 5432/tcp | sed 's/.*://')"
export DATABASE_URL="postgresql://conduit:$password@127.0.0.1:$restore_port/conduit"
pnpm --filter @conduit/server db:migrate
unset DATABASE_URL

echo "Checking restored and source database records."
restored_record="$(docker exec "$restore_container" psql -X -U conduit -d conduit -At -F '|' -c \
  "SELECT p.name, l.name, w.position_ms FROM profile p JOIN library_item l ON l.profile_id = p.id JOIN watch_progress w ON w.profile_id = p.id AND w.media_id = l.media_id WHERE p.id = '70000000-0000-4000-8000-000000000002' AND l.media_id = 'backup-rehearsal-title'")"
test "$restored_record" = "Backup rehearsal profile|Synthetic Saved Title|42000"

source_count="$(docker exec "$source_container" psql -X -U conduit -d conduit -Atc \
  "SELECT count(*) FROM library_item WHERE profile_id = '70000000-0000-4000-8000-000000000002'")"
restored_post_backup_count="$(docker exec "$restore_container" psql -X -U conduit -d conduit -Atc \
  "SELECT count(*) FROM library_item WHERE media_id = 'written-after-backup'")"
test "$source_count" = "2"
test "$restored_post_backup_count" = "0"

echo "PASS: PostgreSQL 17 app migrations, synthetic profile/library/watch-progress backup, separate-volume restore, invalid-archive rejection, and source-volume preservation."
