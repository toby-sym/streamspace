# Jellyfin browse-only trial

This review branch combines an opt-in Jellyfin **metadata browse** candidate with separate, test-only private playback code. The browse Compose file, `compose.coolify.jellyfin-trial.yaml`, is not selected by the current release resource. The release root remains `/compose.yaml`. Do not switch the live Coolify branch or Compose Location as part of review. The ordinary Streamspace app remains browse-only; Seerr requests and automatic media acquisition remain off.

## Compose and route

Use `compose.coolify.jellyfin-trial.yaml` only for a separately approved trial. Its Postgres mapping must pass the read-only volume preflight against the existing instance before any switch. The root `compose.yaml` remains byte-identical to the release version. The variant preserves the `streamspace-postgres` volume key, the web service on internal port 8080, server on 3000, stable update track, and disabled update checks. Jellyfin is internal-only; the media bind is read-only and requires an already verified host path.

The integration stays disabled by default. The server needs all four `STREAMSPACE_JELLYFIN_*` settings before it registers the profile-gated browse route. The profile-grant JSON contains server-side Jellyfin credentials: enter them only in the approved server environment, never in browser configuration or logs. For private Compose HTTP, set the exact service URL `http://jellyfin:8096` and explicitly enable `STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP=true`. Keep the other variables empty/off to leave the feature disabled.

The normal Library preview reports titles for the authenticated, mapped Streamspace profile and exposes no media URL or Play action. The private playback handler is exercised only by a separate loopback test composition; it is not registered by the normal app entrypoint. No production private ingress has been selected, and iPhone/browser playback is not verified.

## Preconditions

Before applying any Compose variant to an existing Coolify resource, confirm the Postgres container’s actual mount source and the backing filesystem using read-only host checks. Keep the same Compose project and verify it selects the existing `streamspace-postgres` volume. If the mount identity or physical storage cannot be established, use a separate staging resource and a distinct volume. Do not change the live Coolify branch, Compose path, webhook, or deployment settings as part of this candidate.

## Validation

`python3 scripts/test_coolify_jellyfin_trial.py` runs Docker Compose config rendering only. The branch-only preflight smoke also resolves both `compose.yaml` and `compose.coolify.jellyfin-trial.yaml` against an isolated Postgres volume and tests marker preservation/rollback; neither check validates the live host. It checks disabled defaults, server-only placeholder passthrough, internal service topology, and the retained Postgres volume name. It does not start containers or validate the host mount, Jellyfin account grants, Coolify routing, or production playback.


## Review snapshot and evidence

- Browse-only release-based candidate: [`e7f34ef`](https://github.com/toby-sym/streamspace/commit/e7f34efbef7486811bb64259998835a15b158844). Its disposable backup/restore rehearsal passed in [run 50962835274](https://github.com/toby-sym/streamspace/actions/runs/50962835274). That evidence is for this earlier SHA only.
- Private playback review head: [`a07c01b`](https://github.com/toby-sym/streamspace/commit/a07c01bc9b32bb4daf5a4eaf1136c6ad6b2d0022) on `feature/jellyfin-private-playback-review`. Full CI passed in [run 51040867860](https://github.com/toby-sym/streamspace/actions/runs/51040867860); the separate disposable playback run passed in [run 51040867943](https://github.com/toby-sym/streamspace/actions/runs/51040867943).
- At `a07c01b`, the web suite passed 90 files / 475 tests; the server suite passed 31 files / 127 tests. The tests include profile-scoped Continue Watching, completion/removal, and resume UI behavior. The private playback run used generated H.264/AAC media, disposable Postgres and the pinned Jellyfin image; it verified real Chromium Library Play, decode/seek, bounded Range, profile checks and logout denial.
- The backup/volume rehearsal was **not rerun at `a07c01b`**. Treat run 50962835274 as earlier candidate evidence, not a same-head gate. Linux WebKit fetched the synthetic media but rejected its decoder; that is not an iPhone Safari playback pass.

The root `compose.yaml` blob at `a07c01b` is byte-identical to release `aba9065` (Git blob `db1314b7c6df161ce6f2b559d68a26ac05018cf5`). Main remains `3625032`; release remains `aba9065`. This review did not change either ref.

## Operator handoff

### Browse-only trial

1. Before any Coolify change, record the current resource's branch and Compose Location (`/compose.yaml`), Compose project name, and Postgres container ID. Do not rely on the volume key alone.
2. Read the Postgres data mount and backing filesystem:
   ```sh
   docker inspect <postgres-container-id> --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}type={{.Type}} name={{.Name}} source={{.Source}}{{end}}{{end}}'
   docker volume inspect <reported-volume-name> --format '{{.Mountpoint}}'
   findmnt -T <reported-mountpoint>
   df -h <reported-mountpoint>
   ```
   Compare the resolved Postgres source for the current `/compose.yaml` and candidate `compose.coolify.jellyfin-trial.yaml` using the **same** Compose project. Inspect only the Postgres volume mapping; do not paste rendered config or environment values into logs or chat. Refuse the same-resource switch if the current and candidate data mounts do not resolve to the same existing volume and physical storage.
3. Make a protected custom-format backup before switching. Keep the output in owner-controlled storage, and verify its archive listing:
   ```sh
   umask 077
   docker compose -p <project> -f /path/compose.yaml exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > /secure/path/streamspace-before-trial.dump
   pg_restore --list /secure/path/streamspace-before-trial.dump
   ```
   Before relying on the backup, restore it into a disposable Postgres instance of the same major version on a **different volume** and check a synthetic marker and representative app rows. Do not test restore against the live volume.
4. Keep the browse feature disabled until the server-only Jellyfin settings and profile grants have been entered through the approved private operator path. Do not publish Jellyfin ports or credentials. If mount identity is uncertain, use a separate staging resource with its own volume.
5. Roll back by restoring the previous release branch and `/compose.yaml` resource settings, keeping the original Postgres volume. Confirm the original app and database health before considering any restore; do not delete or recreate the original volume.

### Private playback and Seerr gates

The disposable run does not choose a production private network or prove physical-device behavior. Before any private playback trial, Toby must choose a private HTTPS ingress reachable by the intended devices. Keep media off the public Cloudflare-proxied entry, use a physically separate private listener, and do not treat Host or forwarded headers as privacy controls. On a real iPhone, sign in, select the mapped profile, play/seek the authorized fixture, switch profiles, sign out, and confirm later Range requests are denied. Record the actual browser and network path; Linux Chromium evidence is not physical Safari evidence.

Seerr remains preview-only. A real browser sign-in/session-link test and explicit per-profile permission, quota, duplicate, and ambiguous-write policy are still required before any request write is enabled. Do not use a shared admin session to bypass user permissions. No provider writes or external content requests were made in this review.
