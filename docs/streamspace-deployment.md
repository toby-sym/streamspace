# Streamspace Coolify deployment runbook

This runbook describes a source-built Streamspace release candidate. It does
not activate a live deployment. The remote `release` branch remains at the
untouched upstream Conduit baseline commit
`33c05130f20fcf255b63a0ba33fb095d40a360ab` until this exact candidate passes
the full Compose build and its promotion checks. This candidate intentionally
replaces the inherited root `compose.yaml` with the fork-safe definition below;
`main` retains its existing upstream/development root Compose file.

The configuration keeps the upstream PostgreSQL, server, and browser client
layout. It preserves Conduit's Stremio-compatible add-on install and source
selection flows. It builds fork-owned images locally and does not publish or
pull images from the upstream Conduit namespace. Client update checks are
disabled until Streamspace has its own reviewed update feeds.

## Compose settings

Use the root file `compose.yaml` with Docker Compose build strategy:

| Coolify setting | Value |
| --- | --- |
| Source repository | `https://github.com/toby-sym/streamspace` |
| Branch | `release` only after that branch contains a reviewed, fork-safe deployment configuration |
| Base Directory | `/` |
| Docker Compose Location | `compose.yaml` |
| Public service | `web` |
| Public service internal port | `8080` |
| Server internal port | `3000`, private to the Compose network |
| PostgreSQL internal port | `5432`, private to the Compose network |
| Host port mappings | None |

The candidate's root Compose file builds the fork's `server` and
`web-coolify` targets from this checkout. It uses the official PostgreSQL
image as a private database service. It does not pull Conduit application
images from the upstream registry or publish images to any registry.

The UI, account endpoints, and metadata/API routes share one HTTPS origin.
Coolify should route that hostname to service `web` on container port `8080`.
The web container proxies app API routes to `server:3000` over the Compose
network. PostgreSQL is not given a public domain or host port. The Coolify
Compose documentation says to set the repository base directory and the file
path relative to it; the root-relative values above match this file.

`docker/nginx.coolify.conf` forwards the original HTTPS scheme from the trusted
Coolify proxy to the API. Keep the public proxy responsible for replacing
client-supplied forwarded headers before they reach this container. Verify the
login and recovery flows through the final HTTPS route before opening the
service to users.

## Runtime variables and secrets

Set these values in the Coolify resource's private environment. Do not put real
values in Git, build arguments, screenshots, webhook URLs, or chat.

| Variable | Value and handling |
| --- | --- |
| `CONDUIT_URL` | Full public origin, for example `https://stream.example.net`; set the same URL for `BETTER_AUTH_URL` and `WEB_ORIGIN` through the Compose file. |
| `POSTGRES_PASSWORD` | Stable 64-character hex password; changing it requires coordinated database password rotation. |
| `BETTER_AUTH_SECRET` | Stable random session/signing secret. Back it up with the database. |
| `ADDON_ENCRYPTION_KEY` | Stable 64-character hex key. Losing it can make encrypted add-on credentials unreadable. |
| `CONDUIT_BOOTSTRAP_TOKEN` | Private, one-time owner setup token. The application requires a non-empty value only in `setup-token` mode. Compose supplies an empty value when it is unset. |
| `CONDUIT_BOOTSTRAP_MODE` | Starts as `setup-token` with the token configured. After owner setup switch to `manual` and remove the bootstrap token from the runtime environment. |
| `STREAMSPACE_RELEASE_VERSION` | Optional display/version value; use the exact release version when one exists. |
| `TRAKT_CLIENT_ID`, `TRAKT_CLIENT_SECRET`, `SIMKL_CLIENT_ID` | Optional integration credentials; omit until needed. |

Generate new values directly in a trusted shell or secret manager, then paste
them into Coolify's secret fields:

```sh
openssl rand -hex 32  # POSTGRES_PASSWORD
openssl rand -base64 32  # BETTER_AUTH_SECRET
openssl rand -hex 32  # ADDON_ENCRYPTION_KEY
openssl rand -base64 32  # CONDUIT_BOOTSTRAP_TOKEN
```

Do not rotate the database password or either application secret during a
routine redeploy. Set `CONDUIT_BOOTSTRAP_MODE=manual` after first-owner setup
and remove `CONDUIT_BOOTSTRAP_TOKEN` from Coolify. Compose then resolves the
manual-mode configuration with the token unset, and the server accepts that
configuration. In `setup-token` mode, Compose still resolves the empty default,
but the server rejects startup when the token is missing or blank. The server
performs this validation before opening its database connection; keep that
application check intact. Manual mode continues to disable public first-owner
registration. The Compose file disables upstream update checks while the fork
has no Streamspace-owned update feed.

To verify only Compose interpolation, use disposable values and do not print
the resolved configuration:

```sh
for mode in manual setup-token; do
  env -u CONDUIT_BOOTSTRAP_TOKEN \
    POSTGRES_PASSWORD=compose-preflight-only \
    BETTER_AUTH_SECRET=compose-preflight-only \
    ADDON_ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
    CONDUIT_URL=https://streamspace.example.invalid \
    CONDUIT_BOOTSTRAP_MODE="$mode" \
    docker compose --env-file /dev/null -f compose.yaml config --quiet
done
```

This checks Compose expansion, not server startup. The server's existing
`loadConfig` validation runs before database initialization; `config.test.ts`
keeps the setup-token missing-token rejection covered. A missing token is
expected to let Compose resolve in either mode, then be rejected by the server
only in `setup-token` mode.

## Build and first-owner setup

On this release candidate, root `compose.yaml` is fork-safe and builds the
`server` and `web-coolify` Dockerfile targets from this checkout. The separate
`main` branch intentionally keeps its existing root Compose file and
development/upstream setup. No upstream application image, registry, publishing
workflow, signing target, or update channel is involved in this candidate.

After release contents, branch, and target host are verified and approved:

1. Create a Coolify Compose application connected to the fork. Use the root
   paths and `release` branch above. Keep auto-deploy set to **Manual deployments
   only** for the first deployment.
2. Enter the required variables in Coolify and choose the public hostname. Set
   the Coolify domain to `https://<chosen-hostname>` and route it to `web:8080`.
3. Deploy manually. Confirm PostgreSQL and server health, then check the public
   `/health` route through the chosen HTTPS hostname.
4. Open the site and create Toby's owner account with the bootstrap token. Do
   not create a production account during a fixture test. Switch the bootstrap
   mode to `manual`, remove the token, and redeploy.
5. Verify owner login, account recovery, profile creation, add-on install,
   manifest/catalog/source requests, playback, seeking, and watch progress
   through the actual browser URL.

## Cloudflare Tunnel scope

Use one Tunnel public hostname for app traffic only. Route it to the Coolify
proxy's private HTTP entrypoint on port `80` when `cloudflared` can reach that
proxy on a verified private Docker network; otherwise use the verified private
host address and listener. Coolify then routes the host to `web:8080`. Do not
route Tunnel traffic directly to PostgreSQL or the server port. Do not publish
container ports to the Internet. The Tunnel and hostname were not configured
for this task because the Coolify instance, hostname, Cloudflare zone, and
permissions have not been verified.

Cloudflare Tunnel public hostnames proxy traffic through Cloudflare. Its current
documentation says Free, Pro, and Business public-hostname traffic is subject
to the video/large-file service terms. Therefore send only Streamspace app,
account, and metadata/API traffic through this route. A browser must fetch the
selected media URL directly from the compatible add-on/source by default; do
not relay video through Coolify or the Tunnel. Verify the browser's Network
panel shows the media destination at the selected source host, with successful
range requests and no app-host media relay. A cache bypass or `no-store` header
does not change the route or its terms. If a media source is hosted by Toby,
review the current Cloudflare terms for that source's own hostname and plan.

For each configured add-on, use an authorized source with HTTPS, suitable CORS
headers, byte-range support when seeking requires ranges, and a browser-supported
codec/container. HTTP media on an HTTPS app can be blocked as mixed content.
Third-party proxies can break CORS, ranges, caching, and terms; they are not
part of this deployment design.

## Backups and restore

The database is stored in the Compose volume `streamspace-postgres` (Coolify
adds the project-specific volume name). Back up both that database and the
secret-store values `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, and
`ADDON_ENCRYPTION_KEY`. Store backups encrypted and off-host. Also keep a copy of
the exact source commit and Compose configuration used for each deployment.

From the Compose project directory on the Coolify host, create a custom-format
PostgreSQL backup and copy it to encrypted backup storage:

```sh
docker compose -f compose.yaml exec -T postgres \
  pg_dump -U conduit -d conduit --format=custom > streamspace-db.dump
```

For a restore, stop the server and web services, create a separate staging
resource with a distinct database volume, restore the dump, and use the same
secret values. For example, pipe the saved dump to `pg_restore` in the staging
PostgreSQL container:

```sh
cat streamspace-db.dump | docker compose -f compose.yaml \
  exec -T postgres pg_restore -U conduit -d conduit --clean --if-exists --no-owner
```

Then start the staging server and web services and verify login, add-on
credentials, profiles, Continue Watching, watch history, and playback before
using a restore in production. A rollback across a database migration may
require restoring a matching database backup; do not roll back binaries alone
across an irreversible migration. Never delete the volume as part of an image
rollback.

## Existing account and profile data

Do not access the hosted Conduit account or copy live data without Toby's
direction. Conduit's **Settings > Your data** export includes a profile,
preferences, library, watch progress/history, and add-on snapshots. Add-on URLs
are omitted by default because they can contain credentials. Exports do not
include accounts, password hashes, sessions, household memberships, or the
server's encryption keys. After the fork is deployed, each authorized profile
owner can export and import their own profile; this does not migrate account
authentication. Treat an export with add-on URLs as a secret backup.

## Release, rollback, and upstream fixes

- Keep GitHub Actions disabled. This candidate includes the fork-only workflow
  set from `main`, but the repository-level setting remains off and must be
  reviewed by Toby before any later enablement.
- Keep Coolify auto-deploy disabled. No production webhook is prepared or
  activated. If Toby later chooses automatic deployment, configure a
  GitHub-App integration or a manual GitHub **push** webhook only after the
  release branch contains reviewed fork-safe deployment files and the target
  instance/host is verified. Pin the Coolify app to `release`; verify a push to
  `main` or a topic branch does not deploy. For a manual webhook, keep TLS
  verification enabled and use the same random secret in GitHub and Coolify.
  Never include the secret in this repo.
- Develop on `story/`, `capability/`, `defect/`, or `feature/` branches cut from
  `main`. Test and review there, then integrate the tested topic work into
  `main`. Keep the release-only root Compose file separate from `main`; verify
  the chosen commit, workflow set, Compose file, and fork-only targets before
  any future promotion.
- For rollback, redeploy the last verified release commit and restore its
  matching database backup if migrations require it. Keep the stable secrets
  and volume; do not force-push release or point it at an upstream build.
- To bring in upstream fixes, inspect the upstream commit and all workflow,
  license, notice, add-on, and deployment changes. Bring only needed fixes onto
  a new topic branch from `main`, retain fork CI isolation, run focused checks,
  and integrate into `main` after review. Never merge upstream automation or
  publish to upstream-owned targets.

## References

- [Coolify Compose applications](https://coolify.io/docs/applications/builds/docker-compose)
- [Coolify automatic deployments](https://coolify.io/docs/applications/deployments/automatic-deployments)
- [Coolify manual Git webhooks](https://coolify.io/docs/applications/deployments/manual-webhooks)
- [Coolify networking](https://coolify.io/docs/core/networking-in-coolify)
- [Cloudflare Tunnel routing](https://developers.cloudflare.com/tunnel/concepts/routing/)
- [Cloudflare guidance for delivering videos](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/)
- [Cloudflare Service-Specific Terms](https://www.cloudflare.com/service-specific-terms-application-services/)
- [Portable profile format](portable-profile-format.md)
