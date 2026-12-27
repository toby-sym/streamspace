# Jellyfin and Seerr integration notes

## Private Coolify Compose definition

The opt-in stack candidate is described in
[`streamspace-deployment.md`](streamspace-deployment.md#integrated-media-stack-configuration-default-off-features)
and defined by root `compose.yaml` (with `compose.coolify.media-trial.yaml` as
the identical test reference). Its pinned Jellyfin, Seerr,
Sonarr, and Radarr services start on the private Compose network only when that
separate file is intentionally selected. They have no public port mappings or indexers/download clients. Jellyfin
integration is disabled by default and enabled only through server-side,
profile-scoped settings; Seerr is not connected to Streamspace request writes.
Jellyfin/Sonarr/Radarr see only the owner-provided spare-drive mount, read-only;
this is a startup/wiring trial, not a working acquisition stack. Do not infer
that the configured media path is the right physical disk until verified on
the host. No config was applied to Toby's Coolify resource.

The Streamspace server constructs the Jellyfin adapter and registers its
authenticated browse and capability-only routes when the optional server
settings validate. Private service networking does not solve the browser media
delivery questions: the player has no Jellyfin media URL, and direct browser
playback, Safari HLS, and progress handoff remain unproven. The Compose smoke
tests service availability/failure isolation; the web Library preview and API
route have separate profile-scoped fixture coverage.

This is an experimental, disabled-by-default development slice. The server has
a profile-scoped Jellyfin library adapter, bound server-side to one configured
library ID, and an authenticated read-only route
at `/v1/profiles/:profileId/jellyfin/library`. The route is registered only when the validated optional Jellyfin settings
cause the normal server runtime to construct the adapter. The adapter pages the configured library and ignores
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

The repository has an opt-in isolated runner for this check in
`.github/workflows/jellyfin-disposable-smoke.yml`. It runs only on pushes to
`feature/jellyfin-real-api-smoke` and
`feature/jellyfin-browser-playback-smoke` and
`feature/jellyfin-postgres-resume-smoke`, on the existing standard
`ubuntu-22.04` runner class, with `contents: read`, no repository secrets, no
cache or artifact publication, and no deployment permissions. Before pulling
the pinned image, both the workflow and smoke script require at least 8 GiB
free at Docker's data root.
This is a fail-closed runner-headroom threshold; it is not a claim about
Jellyfin's exact minimum disk requirement. If the runner fails the preflight,
the image pull is not attempted.

The script generates a short H.264/AAC MP4, uses a disposable Docker bridge
with only `127.0.0.1` published to the runner, and creates fresh server
configuration, owner/user credentials, and libraries. Jellyfin's own startup
checks its public plugin manifest, so the container can make normal outbound
requests; no user media or account data is mounted or sent externally. It
tests:

1. Profile A and profile B can each list only their own generated movie via
   the current Streamspace adapter and library gate.
2. The adapter receives `direct-play` from live Jellyfin playback negotiation
   for the generated H.264/AAC movie.
3. One authenticated `Range: bytes=0-1023` media request returns `206` and a
   valid `Content-Range`; the body is cancelled after the status check.

Passwords and user tokens exist only in runner process memory and request
bodies/headers. They are not printed or passed in URLs. Container logs are
used only for startup diagnosis before any test credentials are sent. The
script removes only its named container, network, and temporary files in
`finally`.
Run [50709691175](https://github.com/toby-sym/streamspace/actions/runs/50709691175)
completed successfully on `450ecf553327ec64e49c46e3104219b80b92c7e9` with the
official `jellyfin/jellyfin:10.11.11` image. It verified profile-scoped fixture
libraries, direct-play negotiation for generated H.264/AAC, and an
authenticated `206` range response. It then launched the actual Streamspace
web player in Chromium with that same Jellyfin-generated media. The browser
decoded the video and sought from about 0.5 seconds to 3.6 seconds; its media
request received `206` and a valid `Content-Range`.

For the browser part only, a test harness used a fixed same-origin Vite route
and a loopback-only bridge to one preselected fixture item. The Jellyfin token
stayed in the Node test process; it was stripped from the Vite and Chromium
environments and never put in a URL or output. The bridge forwarded only the
selected media request and Range header to the disposable Jellyfin container.
This verifies actual browser decoding and seeking of bytes returned by
Jellyfin, but the test-only bridge is a relay: it does not prove direct
browser-to-Jellyfin delivery or a production media route. It also does not
prove Safari/iPhone behavior, HLS, or progress persistence for this Jellyfin
flow.

Run [50714665699](https://github.com/toby-sym/streamspace/actions/runs/50714665699)
completed successfully on `46c3604d7a3b36709d5a1c3b84e3aab6c653749f`.
Alongside the disposable Jellyfin checks, it exercised the normal Streamspace
progress sync and progress route modules against a separate disposable
PostgreSQL 16 container. The test created two real profile rows in one
disposable household, with profile access enforced by the server routes. A
test-only auth stub supplied the disposable owner session; this is not a test
of the full production auth stack. After Chromium played and sought the
Jellyfin-generated H.264/AAC media, each profile saved a different position
through the routes. The browser reloaded and resumed at 8 seconds and 17
seconds for the respective profiles. The runner also queried PostgreSQL after
the browser finished and confirmed those distinct rows were still present.

The profile progress requests go through the local synthetic API fixture,
which forwards only the two known fixture profile IDs and progress routes to a
loopback-only Streamspace route server. Its random bearer token is added
server-side and removed from the Vite and Chromium environments; it is not
passed in a URL or printed. Playback still uses the fixed test-only same-origin
bridge described above. This proves real route and PostgreSQL persistence for
the fixture playback flow, not a production Jellyfin integration, direct
browser-to-Jellyfin delivery, or cross-profile Jellyfin grant behavior.

The hosted smoke uses Chromium's DevTools protocol and does not install or run
a WebKit driver. Native desktop WebKit and physical iPhone Safari remain
untested; the Chromium result must not be used to claim either.

The Chromium player smoke separately decodes and seeks a locally generated
H.264/AAC MP4 through the normal web player, then reloads the app and verifies
two synthetic profiles keep distinct resume positions through a disposable
in-memory API fixture. This exercises browser playback and profile-scoped
resume behavior only. It does not use Jellyfin's media bytes or database and
does not prove that Streamspace can play a Jellyfin item in a browser.

## Browser playback decision

The real Jellyfin UI remains a read-only preview. Its server endpoint returns
only the capability label; it deliberately discards source IDs, media paths,
URLs, and required headers. The preview rows are not connected to the web
player. The browser-player smoke exercises the generic player with local
synthetic sources, separately from Jellyfin. Its media fixture serves the
generated file directly to Chromium; the progress fixture is in-memory.

The disposable browser smoke now verifies that Chromium decodes and seeks
Jellyfin-served fixture bytes through the test-only same-origin bridge above,
and that separate profile positions are saved and resumed through the real
progress route modules and PostgreSQL. The bridge is not shipped or enabled by
the app. The production adapter and library preview still discard media
source IDs, paths, URLs, and required headers, and the Streamspace application
does not wire Jellyfin playback into its normal player. Keep the explicit
“playback not connected” UI until the app has a reviewed profile grant and
media-delivery design; this runner result is not evidence of a production
playback path.

For a manual local run, the equivalent requirements are a Docker host with
8 GiB free at its Docker data root and `ffmpeg`, Node/pnpm dependencies, and
`tsx` available. Do not run the image pull on a known disk-constrained shared
executor and do not prune shared Docker state to make room.

The check's API sequence is:

1. Start the pinned official image with fresh temporary `/config`, `/cache`,
   and read-only generated media mounts.
2. Complete first-owner setup, create two separate movie libraries, create two
   non-administrator Jellyfin users, and restrict each user to its own library.
3. Resolve each disposable user's token server-side for a synthetic fixture
   profile and exercise both scoped library adapters, playback negotiation,
   and one byte-range request. Tokens never go into URLs or report output.
4. Tear down only the check's named container/network and its temporary files.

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

## Seerr request smoke gate and private wiring

The profile request path has now been exercised through the actual pinned
Seerr v3.5.2 service and the Streamspace server route in Actions run
[51360130518](https://github.com/toby-sym/streamspace/actions/runs/51360130518).
The test used two disposable non-admin Seerr sessions and encrypted Streamspace
profile mappings. One profile submitted a fixed synthetic movie; only that
profile received its pending title/status, the other profile stayed empty, and
an explicit repeat returned a duplicate result without automatic retry. The
test also covered unmapped, expired, mismatched, non-owned profile, unlink, and
service outage cases. Session cookies and provider IDs stayed server-side.

Seerr v3.5.2 always resolves requests through its fixed TMDB client before
creating a request. The disposable test therefore runs Seerr on an internal
Docker network with no external egress and provides only a locally generated
HTTPS fixture for `api.themoviedb.org`. Seerr trusts a temporary test
certificate through `NODE_EXTRA_CA_CERTS`, so normal TLS and host verification
remain enabled. The fixture returns metadata for one allowlisted synthetic ID
and records only method/path; it does not serve an external catalog. The test
proves real Seerr request/status and duplicate behavior against synthetic
metadata, not TMDB, real media acquisition, or an ARR import. The pinned source
for Seerr's fixed metadata client is
[`server/api/themoviedb/index.ts`](https://github.com/seerr-team/seerr/blob/v3.5.2/server/api/themoviedb/index.ts).

The per-profile session-link and explicit request UI are now wired behind
`STREAMSPACE_SEERR_REQUESTS_ENABLED=true` and a server-only
`STREAMSPACE_SEERR_URL`. The default is off. A signed-in owner of a Streamspace
profile can send that profile's Seerr email/password once to the same-origin
server link route. The server calls Seerr's `/api/v1/auth/local`, verifies the
returned `connect.sid` with `/api/v1/auth/me`, rejects admin sessions, and
stores only the encrypted session cookie and Seerr user ID in the profile's
session row using `ADDON_ENCRYPTION_KEY`. The password, cookie, and Seerr ID
are not returned to the browser or added to app logs. Searching, status reads,
and writes use that profile's own session, not a shared Seerr API key. The UI
requires a second explicit confirmation before submitting a request, and it
does not retry an ambiguous write. Seerr remains responsible for enforcing its
own permission and quota policy; Streamspace never sends `ignoreQuota` or
`userId`. The actual built-app link/request path is still awaiting the
disposable browser verification described below. See the
[official request endpoint](https://docs.seerr.dev/api/create-new-request/),
[API authentication](https://docs.seerr.dev/api/seerr-api/), and
[user permission and quota settings](https://docs.seerr.dev/using-seerr/settings/users/).

An earlier pinned disposable-service attempt did not preserve enough
startup evidence to diagnose Seerr readiness. Later disposable runs succeeded:
Actions run [51337960548](https://github.com/toby-sym/streamspace/actions/runs/51337960548)
verified two synthetic non-admin Seerr sessions, profile-bound own-request
reads, mismatch/expiry denial, and the request-permission denial path; it did
not accept a content request. Run
[51337960606](https://github.com/toby-sym/streamspace/actions/runs/51337960606)
verified the disposable Sonarr/Radarr service setup with empty synthetic root
folders/profiles, no indexers/download clients, and no request. A separate
normal-built browser run
[51337960435](https://github.com/toby-sym/streamspace/actions/runs/51337960435)
used a local Seerr-shaped fixture for the UI's synthetic queue-to-available
journey, then the real disposable Jellyfin media path for playback. These
results do not demonstrate a Seerr-to-arr request/import, and they do not
remove the external TMDB metadata gate described above.

For local wiring checks, run `python3 scripts/seerr_local_readiness.py` (or
pass `--base-url http://127.0.0.1:5055` for another local port). It performs
only an unauthenticated `GET /api/v1/status?checkUpdateAvailable=false` against
a loopback URL, disables HTTP proxy use, and prints a short readiness result
without the address or response body. It does not query a catalog, request
media, send a credential, or prove profile mapping. Run its offline synthetic
coverage with `python3 -m unittest scripts.test_seerr_local_readiness`.
Remote hosts and credential-bearing URLs are rejected.

For a later disposable run, the minimum safe setup is:

1. Use a pinned Seerr image and fresh temporary database/config on an isolated
   hosted runner. Keep Seerr on an internal-only container network and, if the
   runner host needs to probe its status endpoint, bind only to runner loopback;
   keep no volume after the job and do not configure real download clients,
   indexers, or production services.
2. Create two disposable Seerr identities, each with ordinary `REQUEST`
   permission and no `ADMIN`, `AUTO_APPROVE`, `MANAGE_USERS`, or
   `MANAGE_REQUESTS` permission. Give each a distinct profile mapping. Test
   using each identity's own authenticated Seerr session; do not submit with
   the shared admin API key or an undocumented impersonation header.
3. The pinned disposable request test covers one fixed synthetic movie, mapped
   request ownership, pending status, duplicate, profile isolation, and no
   automatic retry. The profile link route verifies a real non-admin Seerr
   session before encrypting it in the existing per-profile store. The browser
   smoke for `feature/seerr-profile-link-flow` builds the normal web app and
   exercises two real disposable links, search, one explicitly confirmed
   request and the other profile's independent status against local metadata.
   It is pending exact-head CI; do not treat it as verified until that run
   passes. TV season requests, explicit provider quota exhaustion, and live
   Arr import remain separate gates.
4. Tear down only the job's named services and temporary files. Keep generated
   passwords, session cookies, database credentials, and any API key out of
   artifacts and logs.

### Optional private Coolify wiring checklist

This is a future checklist, not a change to Toby's deployment. If enabled, add
Seerr and its database as separate private services on a private Coolify
network. Do not create public domains or host port mappings for Seerr, the
database, Sonarr, or Radarr. Configure Streamspace with a server-only Seerr
origin, server-only authentication material, and an explicit profile-to-Seerr
user mapping. Keep all of those out of browser responses and client settings.
Use a least-privilege request identity for each profile; never place the
Seerr administrator key in the app's user flow. Persist and back up Seerr's
database/config independently, and verify restoration before relying on it.

Keep Sonarr and Radarr separate and disabled in production until Toby chooses
to wire them. The disposable integration smoke now creates isolated Sonarr and
Radarr containers, gives each an empty synthetic root folder, and configures
them in a disposable Seerr instance using Seerr's supported test/create/read
settings APIs. It asserts Seerr sees each service's quality profile and root
folder, keeps `preventSearch` on, leaves indexers and download clients empty,
and submits no media request. This proves the disposable service wiring only;
it does not configure production or prove a real Seerr-to-Arr import. Do not
assume Streamspace can access Coolify's private service network until the
actual resource/network configuration is checked.

Seerr documents session-cookie authentication. The Streamspace profile link
route is part of normal server startup only when
`STREAMSPACE_SEERR_REQUESTS_ENABLED=true` and a validated Seerr URL are
configured. The signed-in user's existing profile ownership guard runs before
credentials are exchanged. The password is used for one server-side Seerr
login request and is never stored; only the verified non-admin `connect.sid`
session and Seerr user ID are retained server-side, with the cookie encrypted
using the existing `ADDON_ENCRYPTION_KEY`. There is no admin-key fallback or
browser-facing Seerr cookie. A profile can be unlinked explicitly; expired or
unavailable sessions fail closed. Reauthentication currently uses the same
explicit link form; automatic session renewal is not implemented.

The profile request boundary revalidates `/api/v1/auth/me` before each search
or write and checks the mapped identity and request permission. Search and
request status use that profile's own Seerr session. The browser must take a
separate review-and-confirm action before a write; the server does not retry a
write with an uncertain outcome. The `submissionMode` is live only when this
explicitly enabled boundary is registered. Optional Compose passes the URL
only to the server and defaults the integration off.

The real disposable Seerr route smoke uses two distinct non-admin sessions,
one no-request-permission account, local synthetic metadata, a fixed movie ID,
and temporary PostgreSQL. It checks encrypted persistence, profile isolation,
request and duplicate behavior, and denial/recovery states. The new normal
production-built browser journey on the feature branch is still pending CI and
must be reported separately from these route-level checks. No real external
metadata source or production account has been used. TV season/detail mapping,
provider quota exhaustion, and Seerr-to-Arr import are not proven by the movie
request.

Official API references: [Jellyfin authentication](https://kotlin-sdk.jellyfin.org/guide/authentication.html),
[Jellyfin API SDK](https://typescript-sdk.jellyfin.org/),
[Seerr API authentication](https://docs.seerr.dev/api/seerr-api/),
[Seerr search API](https://docs.seerr.dev/api/search-for-movies-tv-shows-or-people/),
[Seerr create request API](https://docs.seerr.dev/api/create-new-request/), and
[Seerr request list permissions and filters](https://docs.seerr.dev/api/get-all-requests/).
