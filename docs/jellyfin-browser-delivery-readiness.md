# Jellyfin browser delivery decision

**Status:** no production media route is implemented or approved. The current Streamspace adapter supports profile-scoped library listing and capability negotiation only. Do not infer browser playback from a Jellyfin `direct-play` response.

## What the current code and test prove

- The server resolves a profile's Jellyfin user grant and sends its access token in the upstream `Authorization: MediaBrowser Token=...` header. The token is not returned to the client.
- The adapter queries `/Users/{userId}/Items` and posts `/Items/{itemId}/PlaybackInfo`; it checks configured-library membership first. It returns only a capability state. It discards media-source IDs, paths, URLs and required headers.
- Jellyfin documents playback negotiation and video delivery separately. Its SDK/API exposes `PlaybackInfo` and video endpoints; successful negotiation does not prove the browser can fetch the media URL, use Range, or decode it.
- The opt-in media Compose file pins `docker.io/jellyfin/jellyfin:12.4@sha256:fea863d0cd9ec445985d9c75fc6ed64e38a1d2766cf0c250a33d553f4fc1b771`. Docker Hub lists the official `12.4` tag, and Jellyfin's release page identifies Server 12.4. The disposable smoke now uses this exact tag-and-digest reference and asserts that `/System/Info/Public` reports a 12.4 version before testing the same synthetic library, playback negotiation, range, browser decode/seek, and PostgreSQL resumes.

## Delivery options

| Option | Feasible from current code? | What it entails |
| --- | --- | --- |
| Direct browser playback with no reusable browser credential | **No, not demonstrated.** | The browser media element cannot attach the server's private Authorization header. Server-side PlaybackInfo alone does not deliver bytes. This path needs a Jellyfin-supported credential mechanism that is constrained to the selected profile/item and works for media requests. No such Streamspace mechanism exists today. |
| Media-origin-only gated URL | **Design decision; not implemented.** | A short-lived user/item-scoped grant might allow the browser to contact Jellyfin directly, but the pinned version's supported scope, expiry, and use across HLS playlists/segments must be verified first. A bearer in query parameters is not acceptable: URLs can reach history, logs, referrers, and diagnostics. A regular Jellyfin user token in a URL is not a safe substitute. |
| Opt-in same-origin relay | **Technically feasible, but not approved or implemented.** | A Streamspace route could authorize the current session/profile/item on every request, resolve a fixed Jellyfin item server-side, attach the profile's token upstream, and stream Range responses. This keeps the Jellyfin token out of the browser, but makes Streamspace carry media traffic and adds bandwidth, cancellation, and availability costs. HLS must cover each playlist, segment, and key request. It would no longer be direct browser-to-Jellyfin delivery. |

A cookie bridge is also unproven; do not copy passwords or assume an undocumented Jellyfin cookie works. Do not add a proxy or transcode path by default. Keep profile progress in Streamspace's existing profile-scoped store until a sync design is separately tested.

## Verification required before a private iPhone trial

First choose one delivery option. For a disposable trial, use an isolated HTTPS origin reachable only on a private network, a generated H.264/AAC test clip, one non-admin Jellyfin user limited to one test library, and one mapped Streamspace test profile. Do not use production accounts, private add-on URLs, or a global Jellyfin admin token.

On real iPhone Safari, capture a redacted network trace and verify:

1. The selected item and active Streamspace profile are authorized before delivery; profile A cannot request profile B's item.
2. MP4 response status, MIME, byte ranges and seek work; separately exercise HLS playlist and segment authorization if HLS is offered. Record whether requests go to Jellyfin directly or through Streamspace.
3. No reusable access token or credential appears in a URL, browser history, referrer, screenshot, app error, or server log.
4. After revoking the test profile's Jellyfin grant, subsequent requests fail closed. A previously issued direct grant may remain usable until expiry; immediate revocation cannot be claimed without testing the chosen mechanism.
5. Playback progress remains attached to the same Streamspace profile after reload.

A Chromium smoke through the test-only relay does not establish direct delivery, Safari behavior, HLS behavior, or real-device playback. A desktop WebKit result would not substitute for physical iPhone Safari.

## Compose volume handoff

The baseline `compose.coolify.yaml` and opt-in `compose.coolify.media-trial.yaml` use the same `postgres` service and volume key `streamspace-postgres`; the existing source-level topology test checks this against release's Compose definition. The Docker volume's actual project-prefixed name is determined by the Compose project. Keep the project name unchanged during any future Compose Location switch.

A separate branch-only CI workflow starts only the disposable Postgres service with a unique project name, writes a synthetic marker, switches baseline → media trial → baseline, and checks the attached Docker volume name and marker at each step. Run 50721626577 passed this sequence. The workflow tears down only its unique test project/volume. This tests Docker Compose behavior in CI; it does not prove which project or volume Coolify currently uses. Before any real change, back up the database and verify the current Coolify project/service volume mapping; do not switch the live Compose Location as part of this test.
