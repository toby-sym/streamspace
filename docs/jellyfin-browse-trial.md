# Jellyfin browse-only trial

This review branch combines an opt-in Jellyfin **metadata browse** candidate with a default-off private playback listener and Library flow. The browse Compose file, `compose.coolify.jellyfin-trial.yaml`, is not selected by the current release resource. The release root remains `/compose.yaml`. Do not switch the live Coolify branch or Compose Location as part of review. Seerr requests and automatic media acquisition remain off.

## Compose and route

Use `compose.coolify.jellyfin-trial.yaml` only for a separately approved trial. Its Postgres mapping must pass the read-only volume preflight against the existing instance before any switch. The root `compose.yaml` remains byte-identical to the release version. The variant preserves the `streamspace-postgres` volume key, the web service on internal port 8080, server on 3000, stable update track, and disabled update checks. Jellyfin is internal-only; the media bind is read-only and requires an already verified host path.

The integration stays disabled by default. The server needs all four `STREAMSPACE_JELLYFIN_*` settings before it registers the profile-gated browse route. The profile-grant JSON contains server-side Jellyfin credentials: enter them only in the approved server environment, never in browser configuration or logs. For private Compose HTTP, set the exact service URL `http://jellyfin:8096` and explicitly enable `STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP=true`. The private playback listener starts only when both `STREAMSPACE_PRIVATE_INGRESS_HOST` and `STREAMSPACE_PRIVATE_INGRESS_PORT` are explicitly set; the web Play control also remains hidden unless the web build argument `STREAMSPACE_PRIVATE_JELLYFIN_PLAYBACK=true` is explicitly supplied. The trial Compose passes these through with empty/false defaults.

The default web build exposes no Play action and the default server process starts no private listener. The opt-in server listener serves only profile-guarded Jellyfin bytes and progress; the ordinary public app route does not register it. The candidate has no private HTTPS edge or proxy configuration, so private playback remains unavailable until an operator chooses and separately configures a private ingress that serves the app and forwards only the private path to this listener. Candidate CI uses disposable loopback HTTPS edges and generated media to test the normal built Streamspace app; this does not verify a live ingress, iPhone Safari, or an actual Coolify deployment.

## Preconditions

Before applying any Compose variant to an existing Coolify resource, confirm the Postgres container’s actual mount source and the backing filesystem using read-only host checks. Keep the same Compose project and verify it selects the existing `streamspace-postgres` volume. If the mount identity or physical storage cannot be established, use a separate staging resource and a distinct volume. Do not change the live Coolify branch, Compose path, webhook, or deployment settings as part of this candidate.

## Validation

`python3 scripts/test_coolify_jellyfin_trial.py` runs Docker Compose config rendering only. The branch-only preflight smoke also resolves both `compose.yaml` and `compose.coolify.jellyfin-trial.yaml` against an isolated Postgres volume and tests marker preservation/rollback; neither check validates the live host. It checks disabled defaults, server-only placeholder passthrough, internal service topology, and the retained Postgres volume name. It does not start containers or validate the host mount, Jellyfin account grants, Coolify routing, or production playback.


## Review snapshot and evidence

The current candidate is release-based at `aba90655a309b26f1c4a9cddff3a39f8ab8dd30a`. The root `compose.yaml` remains byte-identical to that baseline; the review adds only its separate, opt-in Compose variant and branch-scoped review workflows. Existing release workflows are unchanged. Exact candidate CI links are recorded in the review handoff; none of these checks changes `release` or Coolify.

The private playback smoke builds the normal Streamspace web app with the Play control explicitly opted in, then starts the actual server's separate private listener in a disposable loopback-only composition. The private test edge serves the built app and forwards only `/private/jellyfin` to that listener; the public test edge serves the same app but returns 404 for that path, even with forged forwarding headers. It uses generated H.264/AAC media and disposable Better Auth/Jellyfin/PostgreSQL data. This is CI evidence, not a selected live network topology or a physical iPhone pass.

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
