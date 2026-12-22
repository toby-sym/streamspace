# Private Jellyfin runtime composition

This topic branch composes the existing scoped Jellyfin byte handler, Library Play UI, and production-built browser smoke with a distinct private listener. The new listener helper is used only in the opt-in disposable smoke; normal `buildApp` and `index.ts` startup are unchanged.

## Disposable composition

The hosted `Private Jellyfin playback smoke` workflow builds the web assets with `STREAMSPACE_PRIVATE_JELLYFIN_UI_BUILD=1`, then runs the disposable Jellyfin script with `STREAMSPACE_PRIVATE_INGRESS_SMOKE=1` and `STREAMSPACE_PRIVATE_JELLYFIN_UI_SMOKE=1`. The latter flag requires the former. The composed listener is explicitly bound to `127.0.0.1`, uses a temporary test certificate for HTTPS, and sets `trustProxy: false`. It serves the actual Library component and the existing profile-scoped media route on that same private origin. The ordinary public app is not given that route. Host and forwarded headers do not establish privacy.

The disposable smoke uses generated H.264/AAC media, disposable PostgreSQL/auth data, and a disposable pinned Jellyfin container. It is not a Coolify deployment or proof of a private LAN route. The Playwright browser uses the built Library test entry, not the complete signed-in production navigation shell; report those boundaries when reviewing the result.

## Security and production boundary

The existing handler resolves a fixed, configured Jellyfin item after profile ownership and active-session checks, keeps Jellyfin authorization server-side, and rechecks grants before bounded Range requests. The listener composition accepts only a server-selected IP/port and is never started by the normal server entry point. TLS material in the optional listener options is for disposable tests; production TLS must terminate on an operator-verified private ingress.

This does not select or configure a real ingress provider, bind a production listener, change Compose or Coolify, or make playback available from the public app. No host/forwarded-header test can prove an actual LAN or reverse-proxy boundary. Physical iPhone Safari playback and real-host routing remain unverified.

## Checks

The branch workflow runs the exact revision through locked installation, production web asset build, the disposable Jellyfin/API/auth smoke, and Chromium Library Play/seek/sign-out checks. It requires no secrets and publishes no artifacts. The standard CI workflow also runs the repository tests, lint/checks, and builds.
