# Private Jellyfin app composition status

This branch starts from the existing Jellyfin browser-playback smoke branch. It
adds a reusable server-side composition primitive, not a media endpoint or a
production ingress configuration.

The new server module builds a separate Fastify instance from an explicit
private-route registrar and the same RouteContext used by the application's
authenticated profile routes. It does not call the normal registerRoutes
function, and it sets trustProxy to false. The normal server entrypoint does
not import or start this listener. Its default is off: with no explicit
STREAMSPACE_PRIVATE_INGRESS_HOST and STREAMSPACE_PRIVATE_INGRESS_PORT, no app or
listener is created. The bind host must be an IP literal; hostnames and
partially configured binds fail closed.

The unit test binds only to 127.0.0.1. Spoofed Host, X-Forwarded-For, and
X-Forwarded-Proto do not change the socket-derived client IP or protocol. A
separate public test listener does not have the private route. This establishes
process/listener separation in the test; it does not establish that any real
reverse proxy, hostname, firewall, or LAN ingress is private.

## Playback is still blocked

This is not a working Library Play implementation. The current Jellyfin
adapter returns browse metadata and playback capability only; it does not
provide a server-authorized direct-play byte stream. The normal Library preview
still says playback is not connected. No private media route is registered in
either the regular app or this composition primitive, and this change does not
add a test-only React entry or claim an in-app play/seek/resume result.

The next implementation slice must add an item-scoped streaming handler that
reuses the existing session and canAccessProfile checks, revalidates the
server-side Jellyfin profile grant and item membership for each bounded Range
request, and keeps Jellyfin credentials out of client URLs and headers. Only a
separate private app can register that handler. The public app must continue
returning 404 for the private path. An operator must still choose and verify a
private HTTPS ingress that routes the same-origin app and private-only path;
Host or forwarded headers are not evidence of that boundary. Keep activation
and any Compose wiring blocked until those pieces and the ingress decision are
reviewed.

Run the focused server test with the repository's Vitest filter for
src/private-ingress.test.ts. Branch CI also runs full tests, lint, build, and
browser playback checks. None of those checks touches Coolify or release.
