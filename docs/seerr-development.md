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

Do not add an external write call until identity and authorization are designed
end to end. Official Seerr API docs say request creation requires `REQUEST`,
and administrators or users with Auto-Approve can have requests approved
automatically. The create request endpoint accepts a TV season list and can
return `409` for a duplicate, `403` for permission/quota, or `202` when no
eligible seasons remain. Its API-key middleware defaults API-key calls to the
administrator identity; `X-API-User` can override that identity. Therefore a
server-held administrator key is not a safe substitute for a mapped profile's
authorized Seerr identity. A production design still needs an explicit,
owner-authorized profile mapping, Seerr permission/quota enforcement under the
correct user, duplicate and ambiguous-write handling, and no automatic retry
after an unknown write outcome. Do not pass an API key, user ID, base URL, or
request ownership from the browser.

References: [create request](https://docs.seerr.dev/api/create-new-request/),
[per-user quotas](https://docs.seerr.dev/api/get-quotas-for-a-specific-user/),
[per-user requests and statuses](https://docs.seerr.dev/api/get-requests-for-a-specific-user/),
[Seerr API authentication](https://docs.seerr.dev/api/seerr-api/), and the
[official API-key middleware](https://github.com/seerr-team/seerr/blob/develop/server/middleware/auth.ts).
