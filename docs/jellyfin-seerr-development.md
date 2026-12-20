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
