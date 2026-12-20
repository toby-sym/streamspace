# Jellyfin and Seerr integration notes

This is an experimental, disabled-by-default development slice. The server has
a profile-scoped Jellyfin library adapter, bound server-side to one configured
library ID, and an authenticated read-only route
at `/v1/profiles/:profileId/jellyfin/library`. The route is not registered
unless the application is explicitly given the adapter; the normal app does
not construct it yet. The adapter pages the configured library and ignores
non-movie rows. Its local contract tests use a synthetic Jellyfin API
response named `Authorized H.264 Fixture`. They verify that the current
Streamspace session and household membership protect the route, and that each
profile's delegated Jellyfin token is sent only as an upstream Authorization
header. No production Jellyfin service, database token storage, web catalog
surface, media URL, H.264 decode, or direct playback was exercised by these
tests.

The adapter deliberately stops before playback. Jellyfin media endpoints can
require user authentication, while a browser media element cannot attach the
server's private Authorization header. Do not put an API key or profile token
in a browser URL. A real direct-play design needs a supported user-scoped
credential flow and device-network routing that lets the browser reach the
Jellyfin host. Keep playback direct when that is possible; any same-origin
media relay needs separate review and explicit opt-in. Keep progress in
Streamspace's existing profile-scoped store (`watch_progress` is keyed by
`profile_id` and `video_id`) until a deliberate sync design is tested.

## Credential-safe media delivery boundary

Jellyfin's SDK uses an access token on its API client, and its playback-info
operation returns source/stream choices with controls for direct play, direct
stream, and transcoding. That is enough to design server-side catalog and
playback negotiation, but it does not establish that a browser media element
can attach a private Jellyfin Authorization header to a direct MP4 request or
all HLS playlist/segment requests. The current web integration therefore makes
no promise about custom-header behavior in Safari or native HLS.

- **Direct browser delivery** is the preferred eventual path only when the
  selected profile is authorized by Jellyfin and the browser can reach the
  chosen HTTPS or private-LAN media endpoint. The header-only user token stays
  server-side. A device test must verify the actual media request, range/seek,
  and authorization behavior, including playlist and segment requests for HLS.
- **A token in a stream URL** is rejected for this design. It would expose a
  credential to browser URL surfaces and potentially request logs/history.
  Do not substitute API-key query parameters or signed credentials in links.
- **A server-side media relay** could keep Jellyfin credentials off the
  browser, but it stops being direct browser-to-Jellyfin playback and makes
  Streamspace carry media traffic, range requests, and cancellation. No relay
  or transcoder is implemented or enabled by default.
- **A browser cookie/session bridge** is not assumed. It would need an official
  supported session-sharing design and real browser validation; do not copy
  Jellyfin passwords or depend on an undocumented cookie handoff.

Jellyfin exposes a posted playback-info API and documents separate flags for
direct play, direct stream, and transcoding. The next playback spike should use
that API only on the server with a profile-scoped grant, then test a local
authorized H.264/AAC fixture through the actual Streamspace player. First
verify that the browser can fetch the selected media bytes without a secret in
the URL; then test decode, range/seek, and errors. If no credential-safe direct
path is supported, keep playback unavailable and review an opt-in relay
separately instead of silently proxying or transcoding. [Jellyfin API
authentication](https://kotlin-sdk.jellyfin.org/guide/authentication.html),
[playback-info methods](https://typescript-sdk.jellyfin.org/classes/generated-client.MediaInfoApi.html),
[playback negotiation options](https://typescript-sdk.jellyfin.org/interfaces/generated-client.MediaInfoApiGetPostedPlaybackInfoRequest.html).

## Safe next phases

1. Add owner-managed Jellyfin connection settings and encrypted per-profile
   delegated grants. Map one Streamspace profile to a non-admin Jellyfin user
   with access only to the chosen test library. Never copy passwords or use a
   global admin token in browser code.
2. Render one authorized synthetic title in the existing browse flow, then
   verify direct H.264/AAC play and seek from a browser that can reach the
   private test host. Verify two profiles keep distinct resume positions.
3. Add Seerr as a separate optional server-side integration. Use its official
   API for request, queued, and available status; enforce Streamspace profile
   ownership before each operation. Keep API keys server-side.
4. If needed, document Sonarr and Radarr as separate private optional Coolify
   services for media Toby is authorized to manage. Do not configure or expose
   production services as part of this development slice.

Official API references: [Jellyfin authentication](https://kotlin-sdk.jellyfin.org/guide/authentication.html),
[Jellyfin API SDK](https://typescript-sdk.jellyfin.org/),
[Seerr API authentication](https://docs.seerr.dev/api/seerr-api/), and
[Seerr request API](https://docs.seerr.dev/api/create-new-request/).
