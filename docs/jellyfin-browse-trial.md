# Jellyfin browse-only trial

This branch is a release-based review candidate for an opt-in Jellyfin **metadata browse** trial. `compose.coolify.jellyfin-trial.yaml` is an operator-controlled candidate file on this topic branch only; it is not selected by the current release resource. The release root remains `/compose.yaml`. Do not switch the live Coolify branch or Compose Location as part of review. This candidate does not add Jellyfin playback, Seerr requests, or automatic media acquisition.

## Compose and route

Use `compose.coolify.jellyfin-trial.yaml` only for a separately approved trial. Its Postgres mapping must pass the read-only volume preflight against the existing instance before any switch. The root `compose.yaml` remains byte-identical to the release version. The variant preserves the `streamspace-postgres` volume key, the web service on internal port 8080, server on 3000, stable update track, and disabled update checks. Jellyfin is internal-only; the media bind is read-only and requires an already verified host path.

The integration stays disabled by default. The server needs all four `STREAMSPACE_JELLYFIN_*` settings before it registers the profile-gated browse route. The profile-grant JSON contains server-side Jellyfin credentials: enter them only in the approved server environment, never in browser configuration or logs. For private Compose HTTP, set the exact service URL `http://jellyfin:8096` and explicitly enable `STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP=true`. Keep the other variables empty/off to leave the feature disabled.

The Library preview reports titles for the authenticated, mapped Streamspace profile. There is no media URL or Play route. iPhone/browser playback is not part of this candidate.

## Preconditions

Before applying any Compose variant to an existing Coolify resource, confirm the Postgres container’s actual mount source and the backing filesystem using read-only host checks. Keep the same Compose project and verify it selects the existing `streamspace-postgres` volume. If the mount identity or physical storage cannot be established, use a separate staging resource and a distinct volume. Do not change the live Coolify branch, Compose path, webhook, or deployment settings as part of this candidate.

## Validation

`python3 scripts/test_coolify_jellyfin_trial.py` runs Docker Compose config rendering only. The branch-only preflight smoke also resolves both `compose.yaml` and `compose.coolify.jellyfin-trial.yaml` against an isolated Postgres volume and tests marker preservation/rollback; neither check validates the live host. It checks disabled defaults, server-only placeholder passthrough, internal service topology, and the retained Postgres volume name. It does not start containers or validate the host mount, Jellyfin account grants, Coolify routing, or production playback.
