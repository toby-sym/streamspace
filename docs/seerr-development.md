# Streamspace Seerr API slice

This is a read-only development slice, disabled by default. The server exposes
`GET /v1/profiles/:profileId/seerr/search?q=...` only when a server-side
`SeerrClient` is explicitly supplied. The route requires the existing
Streamspace session and verifies that the signed-in user can access the
profile. The caller supplies only a bounded search string; the server resolves
the Seerr user mapping and configured Seerr origin itself.

The client calls Seerr's search endpoint and that mapped user's request list.
It sends the API key in `X-Api-Key`, never in a URL or response. Search results
are capped to 20 items and expose only numeric title ID, movie/series type,
title, a bounded overview, allowlisted availability state, and that mapped
user's request status. If the mapped user's request list is paginated beyond
the first 100 records, unmatched request status is reported as `unknown`
rather than `not-requested`. Other nested Seerr fields, including requestor
details and artwork URLs, are discarded. Upstream failures return a generic
502 without forwarding diagnostics.

No `SeerrClient` is constructed by the regular application yet. A future
server configuration must keep both the API key and profile-to-Seerr-user
mapping server-side and reject duplicate Seerr-user mappings when strict
profile request isolation is required. Do not trust a client-supplied Seerr user ID, base URL,
API key, or request ownership. The adapter is read-only: it does not submit
requests, change status, or access download services.

The fixture tests use synthetic search and request responses for two distinct
profile mappings. They verify that profile A and B receive different request
status for the same title, that arbitrary user IDs and origins in the client
query are ignored, and that nested user details and external URLs do not reach
the client. No real Seerr instance or account was contacted.

The UI also has a deliberately fixture-only request prototype. A deterministic
local browser fixture advertises `submissionMode: "mock"`; only then can a
viewer explicitly submit a movie or selected TV seasons to the local mock.
Search itself never submits anything. The fixture checks profile route scope,
season validity, duplicates, and an unavailable-service response, and advances
a successful mock from pending approval to available after an explicit status
refresh. The browser smoke uses no real Seerr instance or content. The normal
server route and `SeerrClient` remain read-only and do not advertise mock mode,
so the request controls are absent in ordinary Streamspace. This is not a real
Seerr submission implementation.

## Default-off request boundary

`SeerrSessionRequestBoundary` is an injectable server-side boundary for
testing the authorization checks needed before a future request route. It is
not registered in normal app startup, and its constructor defaults to disabled.
When disabled, it returns `disabled` before resolving a profile or making a
network call. The enabled path is tested with an injected fake transport only;
these tests do not call a real Seerr service.

The boundary requires a server-resolved profile grant with a Seerr user ID and
that user's session cookie. Before a single POST, it calls the pinned Seerr
`/api/v1/auth/me` using that cookie and verifies the returned identity matches
the grant. It requires a non-admin session with a positive permission for the
requested media kind: `REQUEST` or `REQUEST_MOVIE` for a movie, and
`REQUEST` or `REQUEST_TV` for a series. Missing, expired, mismatched,
malformed, or administrator identities fail closed. The request body is
allowlisted to media type, media ID, and explicitly selected season numbers;
it does not accept a Seerr user ID, API key, 4K mode, quota override, service,
profile, root folder, or tags from the caller. The user's own Seerr session
remains the authorization context, so Seerr still applies its quotas,
duplicate check, auto-approval behavior, and downstream availability rules.

A request is attempted once. A 409 is surfaced as a duplicate; any ambiguous
transport or upstream result is reported as `outcome-unknown` and is never
retried. This prevents duplicate submissions but does not provide a production
idempotency guarantee. There is no UI, live route, account-link storage,
session refresh, real submission, or production configuration. A real
integration still requires a separate owner-approved profile linking and
session lifecycle design, and an explicit decision about Seerr's
auto-approval policy. Do not enable this boundary in production by merely
changing its constructor flag.

The pinned provider behavior was checked against Seerr v3.5.2 source. Its
`/api/v1/auth/me` returns the user serialization, including `permissions`.
The request endpoint executes with the authenticated session user and checks
the relevant movie or TV request permission and quota. Seerr's generic
permission helper treats ADMIN as an override, which is why this boundary
rejects admin sessions rather than relying on that override. The API-key
middleware instead defaults to administrator ID 1 and allows identity
override via `X-API-User`; a shared server key is not used here.

Official references: [create request](https://docs.seerr.dev/api/create-new-request/),
[per-user quotas](https://docs.seerr.dev/api/get-quotas-for-a-specific-user/),
[per-user requests and statuses](https://docs.seerr.dev/api/get-requests-for-a-specific-user/),
[Seerr API authentication](https://docs.seerr.dev/api/seerr-api/),
[Seerr v3.5.2 request route](https://github.com/seerr-team/seerr/blob/v3.5.2/server/routes/request.ts),
[Seerr v3.5.2 auth route](https://github.com/seerr-team/seerr/blob/v3.5.2/server/routes/auth.ts),
[Seerr v3.5.2 permission definitions](https://github.com/seerr-team/seerr/blob/v3.5.2/server/lib/permissions.ts),
and the [official API-key middleware](https://github.com/seerr-team/seerr/blob/v3.5.2/server/middleware/auth.ts).


## Per-profile connection readiness

The optional session reader now exposes a profile-scoped readiness endpoint:
`GET /v1/profiles/:profileId/seerr/connection`. It reports only one of
`profile-unlinked`, `session-expired`, `session-unavailable`,
`no-request-permission`, or `ready-for-read`, plus whether the injected
mapping store supports unlink. It never returns a Seerr user ID, cookie, URL,
permission mask, or account email. The route remains absent in ordinary
startup unless a server-owned session reader is explicitly injected.

The Add to Library view shows those states and keeps all write actions in
preview mode. Search and status reads do not submit a request. The explicit
`DELETE /v1/profiles/:profileId/seerr/connection` action calls only the
injected store's `unlinkProfile(profileId)`; profile ownership is checked
first. A store without that method returns `unlink-unavailable` and the UI
does not offer the action. Tests use a synthetic per-profile map to prove
unlinking one profile leaves another profile's mapping intact.

**Current implementation boundary:** main has no persistent Seerr session
store and does not register the optional routes in normal startup. The
existing Trakt/Simkl/MDBList encrypted integration table is not a Seerr
session store and is not reused as one. The readiness and revocation contract
is exercised with a synthetic store only; no real account link was created.
Readiness rejects administrator sessions for profile reads to avoid a shared
admin identity exposing other users' request lists.

Before enabling an actual account-link flow, the owner must decide:
- how a profile owner authenticates to Seerr without copying a reusable cookie
  into browser storage or logs;
- where the server durably stores and rotates that profile's session, using
  the existing server encryption key and per-profile ownership checks;
- which Seerr user may be linked to each Streamspace profile and whether one
  Seerr user can be shared;
- what expiry, re-link, and unlink do to an existing session at Seerr; and
- whether real requests remain disabled (recommended default) or require a
  separate explicit owner decision after permission, quota, duplicate, and
  ambiguous-response behavior is verified.

Until those choices are implemented and tested with a real disposable Seerr
account, the status panel is readiness information only and request submission
remains preview-only.

## Persisted session store boundary

A server-side `SeerrProfileSessionStore` now provides a default-off persistence
primitive for an already authenticated, profile-authorized Seerr session. It
uses the existing AES-256-GCM `encryptSecret` helper and
`ADDON_ENCRYPTION_KEY`, stores one encrypted cookie and mapped Seerr user ID
per Streamspace profile, and requires an explicit future expiry. Expired rows
remain identifiable as expired until the profile unlinks; no upstream request is
made for a locally expired grant. Deleting one profile's row does not touch any
other profile.

The store constructor is disabled by default. Ordinary server startup does not
construct it, and no HTTP route accepts a Seerr cookie or calls its link method.
The linking method is an internal primitive for a future owner-approved flow;
this change does not collect credentials or activate account linking. A bad
key length fails construction, and a decryption/key mismatch makes session
lookup fail before any provider request.

Before wiring a real link flow, the owner still needs to decide how the user
authenticates directly to Seerr, what provider session expiry should be trusted,
whether and how refresh/revocation is supported, whether a profile may share a
Seerr identity, and whether provider sessions share the existing
`ADDON_ENCRYPTION_KEY` lifecycle or use a separately managed key. Keep request
writes disabled until the per-user permission, quota, duplicate, and ambiguous
write rules are decided. The conservative default remains unlinked and
read-only.

### Disposable persisted-session read smoke

The `Seerr disposable auth smoke` workflow runs a pinned, private Seerr
container with generated local users and synthetic sessions. The persisted
read-only branch mode writes those synthetic sessions through the default-off
Postgres store, recreates the database client and store, then checks actual
Seerr identity and own-request GETs through the profile-guarded Streamspace
routes. It checks encrypted cookie rows, expiry, per-profile unlink, and
cross-profile isolation. The persisted-read-only guard rejects any POST to
Seerr's content request endpoint. It makes no content requests and has no
external metadata/indexer/download-client path.

That workflow validates the real Seerr API route, not a browser-rendered
Add to Library journey. Existing component tests validate the UI's
readiness/preview states; normal startup still does not inject the store or
register its Seerr routes.
