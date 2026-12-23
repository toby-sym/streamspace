# Private Jellyfin playback trial

The regular Streamspace app and public API remain unchanged by default. The server starts a second listener only when `STREAMSPACE_PRIVATE_INGRESS_HOST` and `STREAMSPACE_PRIVATE_INGRESS_PORT` are both set and a valid server-side Jellyfin URL, library ID, and profile-grant map are configured. Missing values leave the listener off; partial listener values or an enabled listener without valid Jellyfin configuration fail closed. The private listener has `trustProxy: false` and registers only the profile-guarded Jellyfin playback and progress routes.

The optional `compose.coolify.media-trial.yaml` exposes the private listener on the Compose network at port 3101, but publishes no host port. Leave both listener variables empty and `STREAMSPACE_PRIVATE_JELLYFIN_PLAYBACK=false` until the private HTTPS ingress is ready. The public Coolify web config explicitly returns 404 for `/private/jellyfin/`; it never proxies those requests to the server. The web build flag controls only whether the Library Play and resume controls are shown. It grants no access by itself.

## Same-host private entry

For a same-hostname browser flow, the operator needs a private HTTPS ingress that:

1. Is reachable only through the owner's LAN or an already-enrolled private-network device. Streamspace does not install or start a VPN.
2. Presents a certificate valid for the existing Streamspace hostname and routes ordinary app traffic to the existing web service.
3. On that private ingress only, routes the exact `/private/jellyfin/` path to `server:3101` on the Compose network. It must not use a public Cloudflare media route. Do not add this path to the public proxy.
4. Preserves same-origin cookies for the existing Better Auth sign-in. The app has no private IP or credential in the UI and accepts no client-selected Jellyfin origin or media URL.

The current code does not configure split DNS, a Tailscale Serve route, host firewall rules, or a private proxy. It does not trust `Host`, `Forwarded`, or `X-Forwarded-*` headers to establish privacy. The private listener itself is plain HTTP inside the Compose network; private HTTPS terminates at the operator-provided ingress. A same-host, same-origin path route is required so the existing session cookie is sent without cross-origin CORS configuration.

The private handler resolves a fixed item from the configured library using the mapped Jellyfin profile grant, negotiates direct play, and serves bounded HTTP Range responses for H.264/AAC MP4 only. It rejects redirects, arbitrary URLs, unsupported formats, foreign profiles, missing sessions, expired sessions, and revoked grants. Jellyfin credentials stay in server-side environment configuration. Progress is stored in the existing profile-scoped Streamspace table with Jellyfin-namespaced video IDs. There is no media proxy through the public app, no transcode, and no HLS path in this trial.

## Verification boundary and operator gate

The existing disposable browser smoke proves generated H.264/AAC playback, seek, separate profile progress, and session/grant denial inside its loopback test composition. It does not prove the new production startup wiring, a real split-DNS route, physical iPhone Safari, Fire TV playback, or the real Coolify Postgres volume. The current private UI build also remains opt-in and should show a private-network/browser-format recovery message when its private path is unreachable.

Before using this on the existing Coolify resource, verify its current Postgres data-volume name and mount read-only, compare it with the candidate Compose project and `streamspace-postgres` key, and take a restorable backup. Do not switch the resource or bind the private path until that check passes. Configure split DNS and the private HTTPS ingress separately, then verify that the private hostname resolves to the intended private ingress from an enrolled device while public DNS still serves only the ordinary app. Confirm `/private/jellyfin/` is 404 through the public endpoint and only the private ingress routes it to port 3101. Then test login, profile selection, browse, play/seek, reload/resume, profile switch, and sign-out on the real device. Physical iPhone Safari and the Coolify volume/backup remain operator-side gates.

The trial Compose also contains private Seerr/Sonarr/Radarr services, but this change does not enable real Seerr requests, external metadata lookups, indexers, or download clients. Synthetic queue-to-library coverage remains separate from a real provider request.
