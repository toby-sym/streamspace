# Private HTTPS media ingress trial design

Status: test-only design. No media route or ingress configuration is enabled in the app or Compose.

## Provider-neutral topology

Use two independent entrypoints to the same Streamspace deployment:

- **Public app entry:** serves Streamspace UI and ordinary account/API traffic. It must not expose or forward the private media route.
- **Private HTTPS app entry:** a LAN-only DNS/TLS reverse-proxy path to the same Streamspace app origin. When a viewer is on the LAN, they open Streamspace through this private HTTPS origin so the browser's session cookie, UI/API requests, and media request remain same-origin. This can be provided by any router, local reverse proxy, or split-horizon DNS; it does not require a particular VPN product.

Do not publish Jellyfin to the public internet. Keep its service reachable only from Streamspace's private container network. The browser sends its HttpOnly Streamspace session cookie to the private app entry. Streamspace resolves the Jellyfin grant server-side and sends it only in the upstream Authorization header.

A future media handler must accept only a profile ID and Jellyfin item ID, verify the current session owns that profile, re-check the current server-side grant and item membership on every request, construct a fixed Jellyfin URL from configured server origin, and forward Range/response headers. It must reject arbitrary upstream URLs and return no Jellyfin URL, token, or required upstream header to the client. A revocation must deny the next request. Keep response caching off for private media.

The public ingress must not route that handler at all. Do not rely on cache bypass or a header supplied by an untrusted browser to prove the request arrived privately. The private origin must be reached directly on the LAN; if the existing public hostname resolves through a public tunnel, it is not a private media path.

## Disposable smoke evidence

`jellyfin-disposable-smoke.ts` can start a pinned local Jellyfin with generated H.264/AAC media and temporary profile grants. With `STREAMSPACE_PRIVATE_INGRESS_SMOKE=1`, it also starts two ephemeral HTTPS Fastify test entrypoints using a short-lived localhost certificate trusted only by the test client:

- the public fixture returns 404 and does not contact Jellyfin;
- the private fixture requires a synthetic Streamspace session, rejects cross-profile and arbitrary-upstream requests, and checks mapped-item membership;
- a bounded Range request returns the same bytes as Jellyfin with HTTP 206 while the Jellyfin token stays on the server side;
- deleting the test grant prevents the next request from reaching Jellyfin.

This is a test-only route model, not a shipped Streamspace media endpoint or a real ingress. It proves neither Cloudflare nor a private LAN route is configured. It does not prove browser cookie policy, iPhone Safari, HLS, or live profile revocation.

## Acceptance before any real trial

1. Choose a LAN-only HTTPS app origin and verify on the target phone that it resolves and connects directly on Wi-Fi, with a trusted certificate.
2. From a public network, verify the private media path is unreachable and that the public entry never forwards media.
3. With one generated clip and two disposable Jellyfin users/profiles, test mapped access, cross-profile/item denial, Range/seek, and revocation.
4. Inspect network traces at the private reverse proxy and Jellyfin. Confirm media bytes do not traverse the public tunnel and no Jellyfin credential appears in browser URLs, requests, responses, logs, or screenshots.
5. Keep the feature off until all checks pass. Preserve the current Postgres volume and rollback path; no production route or configuration change is covered by this design.

## Synthetic session/profile guard composition

The session-extension smoke additionally starts disposable PostgreSQL and uses the production `requireUser` and `canAccessProfile` guards in a test-only HTTPS Fastify composition. A synthetic Better Auth session resolver reads a cookie-shaped header; no real account or live auth service is used. The existing production Jellyfin library route is registered in this composition, and the test-only Range route reuses those guards and the real profile-scoped Jellyfin adapter.

The test checks an owned mapped profile, a foreign account, an owned but unlinked profile, public-entry denial, a profile-A to profile-B switch, logout, and grant removal. The extra active-profile map in the test-only Range route is not present in normal startup. Current production guards enforce session authentication and household ownership, but do not record which owned profile is active; enforcing profile-switch invalidation in a shipped media route would require an explicit server-visible active-profile binding.

The HTTPS client is Node's TLS client with the ephemeral test certificate trusted as its CA. This is HTTP-level cookie evidence, not a real browser cookie jar. It does not establish cookie attributes on a real login response, physical iPhone behavior, or actual LAN/public ingress separation.
