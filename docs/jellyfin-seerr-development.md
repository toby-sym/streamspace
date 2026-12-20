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

## Disposable real-Jellyfin API smoke

The adapter's request shapes match Jellyfin's maintained API surface: it reads
`/Users/{userId}/Items` with the configured `ParentId`, `IncludeItemTypes`,
pagination and fields; for playback capability it checks item membership under
that user and library, then posts to `/Items/{itemId}/PlaybackInfo` with the
user ID and playback capability flags. Jellyfin's official SDK documents the
user item and playback-info operations. These source-level and mock tests do
not prove a live server accepts the request, advertises the generated MP4 as
direct-play, or serves media bytes.

I attempted one disposable run using the official `jellyfin/jellyfin:10.11.11`
image and the available Docker 29.9.2 engine. The image pull stopped while
registering a layer with `no space left on device` in the Docker VFS. No
Jellyfin server or container was started; no generated media, test user,
library, token, playback-info request, or byte-range request reached Jellyfin.
I did not retry or remove unrelated Docker data. The Docker daemon reported no
Jellyfin image or container after the failed pull.

When a disposable Docker runner has enough space to pull and unpack the
official image, use this one-run checklist:

1. Start the pinned official image with fresh temporary `/config` and `/cache`
   mounts, a read-only generated MP4 mount, and only a loopback host binding.
   Complete first-owner setup locally; do not reuse an account or password.
2. Generate one short H.264/AAC MP4. Put copies in two separate temporary
   movie-library folders. Create two non-administrator Jellyfin users and
   restrict each user to only one of those libraries using Jellyfin's
   per-library user access controls.
3. Resolve each disposable user's token server-side for the corresponding
   Streamspace fixture profile. In a test harness, create an adapter instance
   for each configured library (the current adapter has one server-level
   library ID), then verify that its mapped user gets only that library's
   title while a user without access gets an empty or denied result. Keep
   tokens out of URLs, command output, screenshots, logs and artifacts.
4. For an allowed title, call the adapter's capability route from a dev server
   explicitly configured with that adapter and inspect only its reduced
   result. Separately, using the same disposable user's Authorization header,
   make a bounded `Range: bytes=0-1023` request to Jellyfin's video-stream
   endpoint for that item and verify status and `Content-Range` without saving
   or printing the body. Never put the token in the query string.
5. Tear down the container and temporary configuration/media. Record these as
   Jellyfin server/API and authenticated byte-range results only. They do not
   prove Streamspace browser playback, Safari behavior, client media delivery,
   or profile progress persistence.

The actual endpoints are documented by Jellyfin's [user API](https://typescript-sdk.jellyfin.org/classes/generated-client.UserApi.html),
[media-info API](https://typescript-sdk.jellyfin.org/classes/generated-client.MediaInfoApi.html),
and [video API](https://typescript-sdk.jellyfin.org/classes/generated-client.VideoApi.html).
The official [user-management guide](https://jellyfin.org/docs/general/server/users/adding-managing-users/)
describes per-library access. The [official container guide](https://jellyfin.org/docs/general/installation/container/)
lists `jellyfin/jellyfin` as the supported image.

The gated adapter also has a capability-only endpoint at
`POST /v1/profiles/:profileId/jellyfin/library/:itemId/playback-capability`.
It first queries the configured library for the selected Jellyfin item under
the profile's Jellyfin user, then posts playback negotiation with direct play,
direct stream, and transcoding capability enabled and live-stream auto-open
disabled. It returns only `direct-play`, `direct-stream`, `transcode-needed`,
or `unsupported` (or `profile-unlinked`); an item outside the configured
library is reported as not found. Media source IDs, file paths, direct URLs,
transcoding URLs, and required HTTP headers are intentionally discarded. This
contract tests what Jellyfin advertises, not whether media bytes were fetched,
a transcode was started, or a browser decoded the item.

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

The two remaining delivery choices are materially different. Direct browser
delivery best matches the direct-play goal but needs a supported way for the
browser to authenticate each selected media request; server-side playback
negotiation alone does not provide that. A short-lived browser grant could
avoid a relay, but still exposes a bearer credential to browser URL/header
surfaces and has not been validated for native Safari HLS playlist and segment
requests. A same-origin relay keeps the Jellyfin grant server-side, but makes
Streamspace carry media and range traffic and needs explicit operational and
privacy approval. No delivery topology is selected or implemented here.

## Safe next phases

1. Add owner-managed Jellyfin connection settings and encrypted per-profile
   delegated grants. Map one Streamspace profile to a non-admin Jellyfin user
   with access only to the chosen test library. Never copy passwords or use a
   global admin token in browser code.
2. Render one authorized synthetic title in the existing browse flow, then
   verify direct H.264/AAC play and seek from a browser that can reach the
   private test host. Verify two profiles keep distinct resume positions.
3. Add Seerr as a separate optional server-side integration. Its API supports
   cookie auth and an `X-Api-Key` header. For a single Streamspace login, any
   Seerr key must remain server-side and a profile-to-Seerr-user mapping must
   be checked on every operation. Do not use an admin key to bypass Seerr
   request permissions or let a client supply Seerr user IDs. The documented
   search route is `GET /api/v1/search`; `POST /api/v1/request` requires the
   Seerr `REQUEST` permission. The request list route can expose all requests
   to `ADMIN` or `MANAGE_REQUESTS` users, so its response must be scoped to the
   mapped profile and reduced to allow-listed title/request/status fields
   before returning it. Seerr media availability is separate from request
   approval: documented availability values include unknown, pending,
   processing, partially available, available, and deleted. Start with local
   contract fixtures for search, already requested, pending approval,
   processing, available, empty, and denied states; do not create live requests
   as a test.
4. If needed, document Sonarr and Radarr as separate private optional Coolify
   services for media Toby is authorized to manage. Do not configure or expose
   production services as part of this development slice.

Official API references: [Jellyfin authentication](https://kotlin-sdk.jellyfin.org/guide/authentication.html),
[Jellyfin API SDK](https://typescript-sdk.jellyfin.org/),
[Seerr API authentication](https://docs.seerr.dev/api/seerr-api/),
[Seerr search API](https://docs.seerr.dev/api/search-for-movies-tv-shows-or-people/),
[Seerr create request API](https://docs.seerr.dev/api/create-new-request/), and
[Seerr request list permissions and filters](https://docs.seerr.dev/api/get-all-requests/).
