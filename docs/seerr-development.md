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

The official API supports cookie or `X-Api-Key` authentication. Its request
list can expose all requests to administrator/request-manager users, so future
code must retain the Streamspace profile gate and use the mapped user's
endpoint, then whitelist response fields. Request submission requires Seerr's
`REQUEST` permission and is outside this read-only slice. See [Seerr API
authentication](https://docs.seerr.dev/api/seerr-api/), [search](https://docs.seerr.dev/api/search-for-movies-tv-shows-or-people/),
[requests for a user](https://docs.seerr.dev/api/get-requests-for-a-specific-user/),
and [request-list permissions](https://docs.seerr.dev/api/get-all-requests/).
