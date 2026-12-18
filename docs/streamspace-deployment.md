# Streamspace Coolify deployment runbook

This runbook prepares a source-built Streamspace deployment. It does not
activate a live deployment. This candidate starts from `release` commit
`f57517fc85b8475d279d9145ce2ec729ccb13fb4`, which keeps the upstream Conduit
application baseline and removes its inherited publishing/deployment
workflows. The current `release` root Compose file still points to upstream
application images, so it is not ready for Coolify. The source-built definition
is `compose.coolify.yaml` on `main`; this candidate installs that definition as
its root `compose.yaml` without merging product changes from `main`.

The configuration keeps the upstream PostgreSQL, server, and browser client
layout. It preserves Conduit's Stremio-compatible add-on install and source
selection flows. It builds fork-owned images locally and does not publish or
pull images from the upstream Conduit namespace. Client update checks are
disabled until Streamspace has its own reviewed update feeds.

## Compose settings

On `main`, use `compose.coolify.yaml` to validate the source-built definition.
After a reviewed candidate is promoted, configure Coolify to use its root
`compose.yaml` with Docker Compose build strategy:

| Coolify setting | Value |
| --- | --- |
| Source repository | `https://github.com/toby-sym/streamspace` |
| Branch | `release` only after the reviewed, fork-safe deployment configuration has been promoted there; current `release` is not ready |
| Base Directory | `/` |
| Docker Compose Location | `compose.yaml` on the reviewed release candidate |
| Public service | `web` |
| Public service internal port | `8080` |
| Server internal port | `3000`, private to the Compose network |
| PostgreSQL internal port | `5432`, private to the Compose network |
| Host port mappings | None |

The UI, account endpoints, and metadata/API routes share one HTTPS origin.
Coolify should route that hostname to service `web` on container port `8080`.
The web container proxies app API routes to `server:3000` over the Compose
network. PostgreSQL is not given a public domain or host port. The Coolify
Compose documentation says to set the repository base directory and the file
path relative to it; the root-relative value above matches the release layout.
Do not point Coolify at the current `release` branch.

Before promoting a candidate, validate the source definition on `main` without
printing resolved secrets:

```sh
docker compose -f compose.coolify.yaml config --quiet
```

After the candidate carries the same definition as root `compose.yaml`, validate
that exact file from the release checkout with `docker compose config --quiet`.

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
| `CONDUIT_BOOTSTRAP_TOKEN` | Required for the initial `setup-token` registration only. Keep it private and remove it from Coolify after owner setup. |
| `CONDUIT_BOOTSTRAP_MODE` | Starts as `setup-token`; after owner setup switch to `manual`. The Coolify Compose file allows the retired token to be unset in this mode. |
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
routine redeploy. After the first owner is created, set
`CONDUIT_BOOTSTRAP_MODE=manual`, remove `CONDUIT_BOOTSTRAP_TOKEN` from Coolify,
and redeploy. The server accepts an empty token in manual mode; public
first-owner registration is disabled. If a future database is empty, use the
server CLI owner-creation path rather than re-enabling public setup. The Compose
file disables upstream update checks while the fork has no Streamspace-owned
update feed.

## First deployment

The root `compose.yaml` on `main` is not suitable for this fork deployment: it
pulls `ghcr.io/davidvanderklay/conduit-*`. Use `compose.coolify.yaml` on `main`
for source-build validation; it builds the `server` and `web-coolify`
Dockerfile targets from this checkout. The reviewed release candidate must
carry this fork-safe definition as its root `compose.yaml` before Coolify is
configured. No upstream application image, registry, publishing workflow,
signing target, or update channel is involved.

The workflows retained on `release` run source CI and mobile checks; they do
not build both Compose images. This candidate adds
`.github/workflows/candidate-image-check.yml`, which is restricted to pushes
on this exact topic branch in Toby's fork and builds the two images locally on
an isolated GitHub-hosted runner. It has read-only permissions and uses no
repository secrets, external cache, registry login, image push, or deployment.
The Docker image gate passes only if that workflow completes successfully for
the exact candidate commit. On another isolated runner with enough free
storage, the equivalent manual build uses disposable interpolation values:

```sh
env -u CONDUIT_BOOTSTRAP_TOKEN \
  POSTGRES_PASSWORD=compose-preflight-only \
  BETTER_AUTH_SECRET=compose-preflight-only \
  ADDON_ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
  CONDUIT_URL=https://streamspace.example.invalid \
  CONDUIT_BOOTSTRAP_MODE=manual \
  docker compose --env-file /dev/null -f compose.yaml build --pull server web
```

This builds the Compose `server` and `web` services, whose Dockerfile targets
are `server` and `web-coolify`. It does not publish images or deploy services.
Record the candidate commit and successful output for both targets before
considering release promotion.

Only after the release branch contains the reviewed Compose file and Coolify
target host is verified and approved:

1. Create a Coolify Compose application connected to the fork. Use the root
   paths and `release` branch above. Keep auto-deploy set to **Manual deployments
   only** for the first deployment.
2. Enter the required variables in Coolify and choose the public hostname. Set
   the Coolify domain to `https://<chosen-hostname>` and route it to `web:8080`.
3. Before starting services, verify the promoted release root file with
   `docker compose config --quiet`. Do not use the current `release` root
   Compose file.
4. Deploy manually. After the services start, run the container checks from the
   Coolify host in the Compose project directory, using the release root file:

   ```sh
   docker compose -f compose.yaml ps
   docker compose -f compose.yaml exec -T postgres pg_isready -U conduit -d conduit
   docker compose -f compose.yaml exec -T server wget --quiet --tries=1 --spider http://127.0.0.1:3000/health
   docker compose -f compose.yaml exec -T web wget --quiet --tries=1 --spider http://127.0.0.1:8080/health
   curl --fail --show-error --silent "${CONDUIT_URL}/health"
   ```

   Set `CONDUIT_URL` in the shell to the same non-secret public origin used in
   Coolify before running the final `curl` command.

   PostgreSQL and server have Compose healthchecks; `web` does not. The `web`
   command checks the Nginx `/health` proxy, and the final command checks the
   public HTTPS route. The server route returns `{"status":"ok"}` but does
   not itself query PostgreSQL. Check the server startup logs for migration and
   database errors as well; the server image runs migrations before starting
   the API.

5. Open the HTTPS site and create Toby's owner account using the setup token.
   After successful registration, set `CONDUIT_BOOTSTRAP_MODE=manual`, remove
   the token from Coolify, and redeploy. The Compose file passes an empty value
   when the secret is unset; confirm it is blank at runtime and the owner can
   still sign in.
6. Complete the day-one acceptance checks through the actual browser URL:
   account recovery, profile creation and switching, add-on install, manifest
   and catalog requests, source selection, direct browser playback, seeking,
   and saved watch progress after reload. Confirm browser Network shows media
   requests going to the selected source host rather than the app host. Do not
   use a personal add-on URL as a fixture.

## Later updates

Updates reuse the existing Coolify resource, database volume, and stable
secrets. They do not repeat first-owner registration. Before each update, record
the currently deployed release commit and Compose file and create a database
backup as described below. This is important because the server image runs
`node dist/migrate.js` before starting the API, so a new release may apply
database migrations during startup.

Deploy only a reviewed commit already promoted to `release`, with Coolify still
set to manual deployment. Keep the existing `CONDUIT_BOOTSTRAP_MODE=manual`
setting and leave the bootstrap token unset. After startup, repeat the
container and HTTPS health checks above and the account, profile, add-on,
source, playback, seek, and progress acceptance checks. If a check fails,
follow the rollback steps below; a binary rollback alone may not reverse a
database migration.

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
`ADDON_ENCRYPTION_KEY`; also back up optional integration credentials if they
are configured. Store backups encrypted and off-host. Keep a copy of the exact
source commit and Compose configuration used for each deployment.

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

- The release cleanup removes the inherited publishing and deployment
  workflows. Only `ci.yml`, `mobile-android.yml`, and `mobile-ios.yml` remain
  on `release`; they use read-only repository permissions and do not publish,
  sign, or deploy. The separate candidate image workflow exists only on its
  topic branch. The repository-level Actions setting was not changed here;
  this check will run only if Actions is enabled.
- Keep Coolify auto-deploy disabled. This work has not configured or activated
  a production webhook; verify the current Coolify state before changing it.
  If Toby later chooses automatic deployment, configure a
  GitHub-App integration or a manual GitHub **push** webhook only after the
  release branch contains reviewed fork-safe deployment files and the target
  instance/host is verified. Pin the Coolify app to `release`; verify a push to
  `main` or a topic branch does not deploy. For a manual webhook, keep TLS
  verification enabled and use the same random secret in GitHub and Coolify.
  Never include the secret in this repo.
- Develop on `story/`, `capability/`, `defect/`, or `feature/` branches cut from
  `main`. Test and review there, then integrate the tested topic work into
  `main`. Keep release changes separate and verify the chosen commit, workflow
  set, Compose file, and fork-only targets before any future promotion.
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
