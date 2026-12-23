# Streamspace Coolify deployment runbook

This runbook documents the source-built Compose definition on `release`. At
the start of the main-to-release promotion, the release ref was
[`1f3a92e8aefd5b4bd9fe89a6e072bdc3dbadfc06`](https://github.com/toby-sym/streamspace/commit/1f3a92e8aefd5b4bd9fe89a6e072bdc3dbadfc06).
Its root `compose.yaml` builds the fork-owned server and web images, keeps the
bundled Dockerfile frontend and stable update track, and does not pull upstream
application images. The main branch contains Streamspace UI and workflow-safe
changes; the release Compose file must remain the release-specific root file.

Toby's deployment logs for `1f3a92e` showed PostgreSQL ready, the API healthy,
and the web container started. Public readiness was still failing at 20:59 UK:
HTTPS requests to `/`, `/health`, `/api/v3/health`, and `/robots.txt` each
returned a 302 to the same HTTPS URL. The reported Coolify route is service
`web`, HTTPS, internal port `8080`; the host-networked Tunnel targets the
Coolify proxy on HTTP port `80`, and Coolify's HTTP-to-HTTPS redirect is
reported disabled. The exact redirect source remains unidentified. No live
proxy or Cloudflare settings were changed during this review.

The configuration keeps the upstream PostgreSQL, server, and browser client
layout. It preserves Conduit's Stremio-compatible add-on install and source
selection flows. It builds fork-owned images locally and does not publish or
pull images from the upstream Conduit namespace. Client update checks are
disabled until Streamspace has its own reviewed update feeds.

## Compose settings

The promoted baseline is on `release` and uses its root `compose.yaml`. On
`main`, `compose.coolify.yaml` remains the source definition for review and
development. The intended Coolify resource settings are:

| Coolify setting | Value |
| --- | --- |
| Source repository | `https://github.com/toby-sym/streamspace` |
| Branch | `release` |
| Base Directory | `/` |
| Docker Compose Location | `compose.yaml` |
| Build mode | Docker Compose source build |
| Public service | `web` |
| Public service internal port | `8080` |
| Server internal port | `3000`, private to the Compose network |
| PostgreSQL internal port | `5432`, private to the Compose network |
| Host port mappings | None |

The UI, account endpoints, and metadata/API routes share one HTTPS origin.
When configured, Coolify should route the verified hostname to service `web`
on container port `8080`. The web container proxies app API routes to
`server:3000` over the Compose network. PostgreSQL uses the
`streamspace-postgres` volume and has no public domain or host port. No
hostname, DNS/TLS route, or Coolify resource has been verified for this
baseline.

The release Nginx config forwards the original HTTPS scheme to the API. Keep
the public Coolify proxy responsible for replacing client-supplied forwarded
headers before they reach the container; verify login and recovery through the
final HTTPS route before opening the service to users.

## Original baseline build (historical)

The initial source-build check was for release commit
[`0c74cca0a152ca1b5469da8720eb636089a6eaf5`](https://github.com/toby-sym/streamspace/commit/0c74cca0a152ca1b5469da8720eb636089a6eaf5).
GitHub Actions run [50277647101](https://github.com/toby-sym/streamspace/actions/runs/50277647101)
completed successfully for that commit. This is historical evidence, not the
current release SHA. The workflow checked Compose in
`manual` mode with the bootstrap token unset and in `setup-token` mode with a
disposable token, verified service targets and private ports, then ran
`docker compose --env-file /dev/null -f compose.yaml build --pull --no-cache server web`.
The server uses Dockerfile target `server`; the web client uses `web-coolify`.
PostgreSQL uses `postgres:17-alpine`; the Compose file declares no host ports
and persists its data in `streamspace-postgres`.

The candidate image workflow only listens on pushes to
`feature/streamspace-release-baseline`; it does not run on release pushes. The
other retained CI workflows are scoped to `main` (with mobile path filters).
No image publishing or deployment workflow was included in the promoted tree.

The release image-build run 50277647101 did not publish images, deploy the
application, run migrations against a live database, or verify a Coolify/HTTPS
route. A later isolated runtime smoke did build and start a disposable stack
for the patched candidate; it is described separately below and does not
change the release status. For a future release candidate, require a fresh
successful Compose validation and both image builds from that exact SHA before
promoting it.

The later parser-fix candidate at
[`6c321fa0a17963fcb6ac85b09342e51c2ae0abf4`](https://github.com/toby-sym/streamspace/commit/6c321fa0a17963fcb6ac85b09342e51c2ae0abf4)
passed [run 50322807948](https://github.com/toby-sym/streamspace/actions/runs/50322807948),
which checked Compose and built both `server` and `web-coolify` from that
candidate. It ran on `ubuntu-22.04`, used read-only repository permission, and
did not log in to a registry or push images. Its recorded Docker engine was
28.0.4 (`linux/amd64`), Compose was v2.38.2, and the default Buildx builder
reported `linux/amd64` support. The Coolify host platform is still unknown, so
this does not prove the built images match that host. The release Dockerfile
blob now matches the tested candidate, but the run did not make images
available to Coolify. It used the Compose `development` version fallback; it
does not verify the release version embedded in a production image.

## Isolated runtime smoke (patched candidate only)

The [runtime-smoke run 50313439034](https://github.com/toby-sym/streamspace/actions/runs/50313439034)
passed on the fork-owned `defect/release-runtime-smoke` branch at workflow
commit [`c043d3a9d2b7fbde8f43a7781453f81303ef0bcb`](https://github.com/toby-sym/streamspace/commit/c043d3a9d2b7fbde8f43a7781453f81303ef0bcb).
Its preflight verified the application and Compose tree matched patched
candidate [`23ae71cb888e719f8827528ebec1453a2bc40097`](https://github.com/toby-sym/streamspace/commit/23ae71cb888e719f8827528ebec1453a2bc40097); the only added file was the
runtime-smoke workflow. The candidate is an ancestor of release at the start of this promotion
(`1f3a92e8aefd5b4bd9fe89a6e072bdc3dbadfc06`); this isolated smoke did not
test a Coolify route or the later release Compose update.

On an ephemeral GitHub runner, the workflow built the server and web images,
started Compose without public port mappings, and passed PostgreSQL readiness,
API health, web-proxy health, and web-root checks. With manual bootstrap mode
and no setup token, it created a disposable first owner through the server CLI,
signed in through the web proxy, forwarded the session cookie, verified the
authenticated bootstrap response, created a household and profile, and checked
the resulting bootstrap state. The workflow generated disposable credentials
inside the runner and removed the stack, temporary volume, and local images at
the end. It did not publish images or call a live Streamspace service.

The smoke uses the configured synthetic HTTPS `WEB_ORIGIN`, checks it matches
`BETTER_AUTH_URL`, and sends that public Host plus `X-Forwarded-Proto: https`
through the bundled proxy. An earlier attempt
([50311687450](https://github.com/toby-sym/streamspace/actions/runs/50311687450))
failed because it read the runner-only `CONDUIT_URL` inside the server
container; the corrected workflow uses the container's configured origin.
Better Auth's HTTPS configuration issues Secure session cookies. The smoke
manually forwards the returned cookie inside Node, so it verifies the server
session flow but not browser cookie storage or enforcement.

This isolated check does not verify a Coolify resource, public DNS/TLS or Tunnel
routing, browser login, backup/restore, add-on access, or media playback. It
does not approve or promote the patched candidate. Keep the release branch and
live infrastructure unchanged until their separate review and acceptance
checks are complete.

## Remaining high-priority checks

- Verify the Coolify resource, public hostname, DNS/TLS route, and runtime
  secrets before first use; none has been inspected or configured here.
- Repeat first-owner setup, sign-in, authenticated profile bootstrap, and health
  checks through the actual Coolify HTTPS route. The isolated smoke passed these
  only on a patched candidate with synthetic ingress headers, not through
  Coolify or a browser.
- Run a backup/restore check against a disposable instance; none has been run.
- Verify direct browser playback and seeking with a legal compatible source in
  the deployed app. The README screenshots are synthetic UI fixtures, not
  playback evidence.

The release baseline intentionally retains upstream application code. Later
Streamspace branding and product changes on `main` need their own review and
release before they appear in this baseline.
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

## Prebuilt-image fallback (not configured)

Use this path only if the authorized source-build retry still fails on the
Coolify host. It keeps the existing Git-backed Coolify Compose resource and
root `/compose.yaml`; it does not create a separate Docker Image application.
No Streamspace-owned server or web package names, registry visibility, package
access, image digests, or Coolify pull credentials have been selected or
verified. The successful candidate run above built images locally on its
temporary runner and did not publish them.

### Confirm the target platform and registry first

Before building or publishing anything, record the deployment Docker engine's
platform on the Coolify host:

```sh
uname -m
docker info --format '{{.OSType}}/{{.Architecture}}'
```

Also make the image-check workflow print `RUNNER_ARCH` and
`docker info --format '{{.OSType}}/{{.Architecture}}'`. Candidate run
50322807948 recorded Docker Engine 28.0.4 on `linux/amd64`, Compose v2.38.2,
and a default Buildx builder that supports `linux/amd64`. The Coolify host
architecture is unknown. Build both targets for the verified host platform or
publish a multi-platform manifest that includes it; inspect the published
manifest and confirm that exact platform is present before changing Compose.
Do not infer ARM support from the successful `linux/amd64` runner build.

GitHub Container Registry (GHCR) is a candidate because the source repository
is on GitHub, not a configured choice. First confirm the owner and exact package
names for the server and web images, whether each package will be public or
private, and that the fork's Actions policy permits a narrowly scoped publisher.
GitHub documents `GITHUB_TOKEN` for packages associated with the workflow
repository; a publishing job needs `packages: write` and the package must grant
that repository Actions access. Private GHCR pulls also need registry
credentials on the Coolify deployment server. GitHub currently documents a
classic personal access token with `read:packages` for an external private
package pull. If Toby chooses private GHCR, create and store an approved
read-only pull credential in Coolify's registry credentials, never in Compose,
Git, or workflow logs. No token is created for this plan. If the host cannot
authenticate to the selected registry, stop; do not fall back to a mutable
public tag or a locally loaded image.

This documentation change adds no image-publishing workflow. The successful
candidate workflow only builds on its ephemeral runner. A future
publisher would need separate review and authorization, a fork-and-ref guard,
read-only source access plus `packages: write` only for the publishing job,
commit-specific inputs, and no deployment, signing, update-feed, upstream, or
production credentials. Keep its image outputs in the fork-owned namespace.

### Preserve the Compose resource and pin image content

Build both Dockerfile targets (`server` and `web-coolify`) from the same
reviewed release SHA and verified target platform. Pass the same explicit
`RELEASE_VERSION`, `RELEASE_TAG`, and full-SHA `RELEASE_REVISION` build arguments
to both targets; the Dockerfile embeds release metadata in the images and
builds the web version into its bundle. Record that source SHA, release
version, build run URL, platform, and each resulting registry digest. Use the
digest in Compose (`image: <verified-registry>/<package>@sha256:<digest>`); a
commit tag alone is mutable and is not the runtime pin. Do not use `latest`.
Build with the repository's pinned tools and retain the Dockerfile's optional
BuildKit CA secret mounts when the runner requires the configured build CA;
never disable TLS verification or bake the CA or credentials into an image.

In a separately reviewed release-only Compose change, replace the `build:`
blocks for `server` and `web` with their exact digest-pinned `image:` values.
Keep the existing service names, environment, health checks, dependencies, and
root path. Keep PostgreSQL at `postgres:17-alpine` and preserve the named
`streamspace-postgres` volume. The public route remains Coolify proxy to `web`
on internal port `8080`; `server:3000` and PostgreSQL `:5432` remain private
Compose services with no host port mappings. This keeps app/API traffic on the
same origin and does not change direct browser-to-source media requests.

Before any authorized release promotion, resolve the root file with disposable
non-secret values and check the image list without printing the environment:

```sh
env POSTGRES_PASSWORD=compose-preflight-only \
    BETTER_AUTH_SECRET=compose-preflight-only \
    ADDON_ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
    CONDUIT_URL=https://streamspace.example.invalid \
    CONDUIT_BOOTSTRAP_MODE=manual \
    docker compose --env-file /dev/null -f compose.yaml config --quiet
env POSTGRES_PASSWORD=compose-preflight-only \
    BETTER_AUTH_SECRET=compose-preflight-only \
    ADDON_ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
    CONDUIT_URL=https://streamspace.example.invalid \
    CONDUIT_BOOTSTRAP_MODE=manual \
    docker compose --env-file /dev/null -f compose.yaml config --images
```

Then verify that the Coolify deployment server can pull both exact digests
using its configured registry credentials, and that the Compose diff changes
only the two application image sources. Back up the existing database before
the next authorized deployment; retain the same Postgres volume. Because
release pushes can auto-deploy, do not push an image-reference change until the
package, architecture, Compose resolution, and expected deployment are all
reviewed and Toby authorizes that release update.

See [Coolify Docker registry credentials](https://coolify.io/docs/applications/builds/docker-registries),
[GitHub Container Registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry),
[GitHub Actions package access](https://docs.github.com/en/packages/managing-github-packages-using-github-actions-workflows/publishing-and-installing-a-package-with-github-actions),
[Docker image digests](https://docs.docker.com/dhi/explore/security-concepts/digests/),
and [Docker multi-platform builds](https://docs.docker.com/build/building/multi-platform/).

## Deployment status and post-start checks

At the start of this promotion, `release` pointed to
[`1f3a92e8aefd5b4bd9fe89a6e072bdc3dbadfc06`](https://github.com/toby-sym/streamspace/commit/1f3a92e8aefd5b4bd9fe89a6e072bdc3dbadfc06)
and its root `compose.yaml` built both fork-owned services from the checkout.
The root `compose.yaml` on `main` remains the upstream-image configuration; the
release branch's root Compose definition is intentional and must be preserved.
No upstream application image, registry, publishing workflow, signing target,
or update channel is involved.

Toby's logs for that release showed PostgreSQL and API health and a started web
container, but public HTTPS requests still redirected back to the same URL.
Toby reported that Coolify auto-deploy is enabled and requested this promotion;
a release push may start a deployment. Do not manually redeploy or change live
settings from this runbook. Verify the resulting deployment and public route
separately; container health does not establish browser access.

1. Confirm the existing Coolify Compose resource still uses the fork, `release`
   branch, base directory `/`, and root `compose.yaml`. Toby has reported
   auto-deploy enabled; verify that live setting before a future authorized
   release change.
2. Enter the required variables in Coolify and choose the public hostname. Set
   the Coolify domain to `https://<chosen-hostname>` and route it to `web:8080`.
3. Before starting services, check out the exact reviewed release commit and
   verify its root file with `docker compose config --quiet`. The source-build
   definition was built on the candidate recorded above; this local check
   confirms the chosen Compose file and environment on the deployment host
   resolve as expected. If using the prebuilt-image fallback, validate that
   exact digest-pinned Compose revision here too. Do not substitute `main`'s
   root Compose file.
4. After Coolify reports that the authorized retry has started the services,
   run these read-only container checks from the Coolify host in the Compose
   project directory, using the release root file. Do not start another deploy
   to run them:

   ```sh
   set +x
   docker compose -f compose.yaml ps
   docker compose -f compose.yaml exec -T postgres sh -ec 'pg_isready -q -U conduit -d conduit && echo "database accepts connections"'
   docker compose -f compose.yaml exec -T server sh -ec \
     'body=$(wget -q -O - http://127.0.0.1:3000/health 2>/dev/null) &&
      test "$body" = "{\"status\":\"ok\"}" &&
      echo "server API health OK"'
   docker compose -f compose.yaml exec -T web sh -ec \
     'body=$(wget -q -O - http://127.0.0.1:8080/health 2>/dev/null) &&
      test "$body" = "{\"status\":\"ok\"}" &&
      echo "web proxy reaches API"'
   : "${CONDUIT_URL:?Set the non-secret public origin in this shell}"
   if public_health=$(curl --silent --fail --max-time 10 \
     "${CONDUIT_URL%/}/health" 2>/dev/null) &&
     [ "$public_health" = '{"status":"ok"}' ]; then
     echo "public route reaches API"
   else
     echo "public /health check failed; check DNS, TLS, and Coolify/Tunnel host routing" >&2
     exit 1
   fi
   ```

   Set `CONDUIT_URL` in the shell to the same non-secret public origin used in
   Coolify before running the final check. Do not enable shell tracing (`set
   -x`) or verbose HTTP output; the checks print only generic results and never
   echo the public origin.

   Expect `postgres` and `server` to become `healthy` in `compose ps`; `web`
   has no Compose healthcheck and should be `running`. PostgreSQL's check proves
   that it accepts connections. The direct server check verifies the existing
   API `/health` response. The web check compares that same response through
   Nginx, so an HTML fallback, wrong upstream, or proxy error cannot pass as a
   healthy web/API route. The public check makes the same comparison through
   HTTPS, Coolify, and the Tunnel. These checks do not query PostgreSQL from the
   API. The server image runs migrations before starting; if PostgreSQL is
   ready but the server is not, inspect the private server startup log for
   migration or database connection errors.

   After signing in with a test account, a successful same-origin
   `/v1/bootstrap` request and loaded profile view verifies authenticated API
   access plus the household/profile database reads. In browser developer tools,
   inspect the request status only; its response contains account and profile
   data. Do not copy response bodies, cookies, authorization headers, HAR files,
   or full request URLs into logs or chat. If container health passes but
   bootstrap fails, distinguish session/cookie or forwarded-scheme failures
   from server/database errors using the status and private server logs.

5. Open the HTTPS site and create Toby's owner account using the setup token.
   After successful registration, set `CONDUIT_BOOTSTRAP_MODE=manual`, remove
   the token from Coolify, and redeploy. The Compose file passes an empty value
   when the secret is unset; confirm it is blank at runtime and the owner can
   still sign in.
6. Verify application, add-on, and media readiness separately through the
   actual browser URL:
   - **Application/account:** complete account recovery, profile creation and
     switching, and confirm the authenticated bootstrap/profile view loads.
     Use a disposable test account/profile for checks that change account data.
     This exercises the API and database reads; `/health` alone does not.
   - **Add-on:** install a legal synthetic or otherwise authorized manifest,
     on the disposable test profile, then verify manifest install, catalog
     listing, and source listing as separate steps. A healthy app does not
     establish that an add-on is reachable or compatible. If a step fails,
     inspect the request outcome and browser console error class for CORS,
     mixed content, or manifest/resource errors; do not copy URLs or response
     bodies. Do not use a personal add-on URL as a fixture.
   - **Media:** select a listed source and confirm the media element decodes,
     playback advances, seeking works, and watch progress survives reload.
     In Network, inspect status, content type, and byte-range response (`206`)
     where used; confirm the request destination is the selected source host,
     not the app/API host. Do not copy or log the full media URL, query string,
     request headers, or cookies. If source listing succeeds but a media
     request fails, diagnose that media request separately. If it succeeds but
     playback fails, check browser codec/container support and CORS or
     mixed-content errors. Keep media direct; do not proxy it through Coolify
     or the Tunnel.

## Later updates

Updates reuse the existing Coolify resource, database volume, and stable
secrets. They do not repeat first-owner registration. Before each update, record
the currently deployed release commit and Compose file and create a database
backup as described below. This is important because the server image runs
`node dist/migrate.js` before starting the API, so a new release may apply
database migrations during startup.

Deploy only a reviewed commit already promoted to `release`. Toby reported
Coolify auto-deploy enabled, so a release push can start a deployment; do not
push a release update without his explicit authorization. Keep the existing
`CONDUIT_BOOTSTRAP_MODE=manual`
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

Before relying on a backup, confirm the file is non-empty, check its
recorded SHA-256, and inspect the custom archive:
```sh
test -s streamspace-db.dump
sha256sum streamspace-db.dump
pg_restore --list streamspace-db.dump >/dev/null
```

That validates the archive structure, not a successful database restore. For
restore verification, use a private disposable PostgreSQL container or staging
resource with a distinct volume, restore the dump there, and require
`pg_restore` to finish successfully. Start the matching app revision against
that disposable database and check login and profile data before recording the
backup as restorable. Restrict access because the copy contains user data;
remove the disposable database and volume after the check. Never restore over
the live volume to test a backup.

For an operational rollback, first stop writes, restore the prior Compose
Location and exact known-good release definition, and verify it reattaches to
the original volume. Use the backup only if a migration is incompatible with
the prior binary; then restore into the original volume only as a deliberate
recovery operation after preserving the failed state and confirming the
matching backup. Do not delete the volume as part of an image rollback.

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

### Disposable backup/restore rehearsal

The review branch adds `scripts/test_postgres_backup_restore.sh` and a
branch-scoped GitHub Actions job. It uses the same PostgreSQL 17 Alpine major
as the release Compose and runs this checkout's Drizzle migrations on an empty
source database before writing synthetic household, profile, library, and
Continue Watching rows. It creates a custom-format dump, restores it into a
separate empty named volume, re-runs migrations, and compares the restored
application rows. A post-backup-only row verifies the source volume remains
unchanged by restore. An invalid archive must be rejected while the restore
database stays empty. Temporary credentials and both volumes are removed by
the hosted job; it produces no artifact.

This rehearsal verifies the format and restore mechanics against disposable
PostgreSQL 17 and this candidate's application schema. It does not test an
encrypted/off-host production backup, the live Coolify volume or secret store,
a physical restore, or real user records. Those remain explicit operator
checks before any live Compose change.

## Existing account and profile data

Do not access the hosted Conduit account or copy live data without Toby's
direction. Conduit's **Settings > Your data** export includes a profile,
preferences, library, watch progress/history, and add-on snapshots. Add-on URLs
are omitted by default because they can contain credentials. Exports do not
include accounts, password hashes, sessions, household memberships, or the
server's encryption keys. Saved playback-source keys can also contain stream
URLs, so every export is private even when add-on URLs are omitted. After the
fork is deployed, each authorized profile owner can export and import their own
profile; this does not migrate account authentication. Treat an export as a
private backup, and an export with add-on URLs as a secret backup.

### Move one profile between Conduit and Streamspace

The checked-out web clients expose profile-file transfer at **Settings > Your
data**. This is separate from **Migrate**, which reads Stremio or Nuvio. The
source and destination accounts are authenticated separately; importing never
creates or copies an account, password, session, household, or other profile.

1. On the source server, select the specific profile and choose **Export
   profile**. The export is a UTF-8 JSON file. The web exporter includes device
   preferences from that browser and, by default, omits add-on manifest URLs.
   Select **Include add-on URLs** only when you intend to move those add-ons;
   those URLs may contain credentials. Saved playback-source keys can contain
   stream URLs independently of that switch, so protect the file in either case.
2. Sign in separately to the destination Streamspace server and select the
   profile that should receive the data. Open **Settings > Your data > Import**
   and choose the compatible profile export. Inspect the preview before clicking
   **Import profile** to apply it. Preview validates and counts data but does not
   write it. A warning that an add-on URL was redacted means that add-on will be
   skipped.
3. For an empty disposable profile, use **Merge with existing**. Merge adds new
   entries and updates matching library, progress, and add-on records from the
   archive while retaining unrelated destination entries. It also updates the
   destination profile's name and kids setting from the archive. **Replace**
   deletes that destination profile's library, history, and add-ons before
   importing; use it only when that replacement is intended. Both choices keep
   the destination profile ID and household membership.

The portable archive format is `conduit-profile` version 1. This checkout's
importer accepts version 1 only; it rejects version 0 and version 2 or newer.
The file is limited to 10 MiB and 10,000 entries per section, with validated
identifiers, timestamps, URLs, duplicate keys, and field sizes. See
[Portable profile format](portable-profile-format.md) for the exact fields and
merge semantics. The source version of Toby's hosted instance has not been
checked, so inspect the archive's `format` and `version` locally before relying
on compatibility; do not upload the archive to a chat or issue.

To verify the flow without live data, use an isolated local test instance and a
test-only account/profile, or run the portable-data unit tests. The synthetic
example in [Portable profile format](portable-profile-format.md#example-fixture)
contains no credentials: its preview should show one library entry, one
progress entry, and one add-on entry with zero importable add-ons and a redacted
URL warning. Importing it with Merge into the disposable profile should add the
synthetic title and history; the example add-on is skipped because it has no
manifest URL. Verify only on the disposable profile, then discard its database.
Never test by signing in to or exporting from the hosted account. The
`apps/server/src/profile-import.integration.test.ts` test uses mocked
authentication and an ephemeral PostgreSQL container for backend additive
import coverage; it is not an end-to-end UI export/import test.

## Release, rollback, and upstream fixes

- The release workflow cleanup removed inherited upstream publishing,
  deployment, and release-support workflows before Actions was re-enabled.
  The retained release CI workflows do not publish or deploy. Candidate run
  50322807948 built images locally from `defect/bundled-dockerfile-frontend`;
  it did not publish a package and its branch-scoped workflow is not a release
  publisher. Do not add publishing, signing, update-feed, or deployment jobs
  without separate review and authorization for this fork.
- Toby reports Coolify auto-deploy enabled and requested promotion from `main`
  to `release`. A release push can deploy. The observed self-redirect remains a
  separate public-routing issue. Do not activate another webhook or change live
  settings here. Before later releases, verify the exact Coolify resource and
  branch binding; keep TLS verification on and any webhook secret out of this
  repository.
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

## Optional private media-stack trial

The current `release` branch contains `compose.coolify.media-trial.yaml` at
the repository root. The last verified release source is `6a4e1490`; its root
`compose.yaml` and signed Fire TV publisher remain the normal release path.
The trial file is separate and is not the recorded live Compose Location. The
last recorded Coolify settings were repository `toby-sym/streamspace`, branch
`release`, base directory `/`, and Compose Location `/compose.yaml`; these
settings have not been independently rechecked in Coolify. No trial services,
profile grants, private ingress, or media root have been activated or
live-verified.

Before using the existing Coolify resource, verify its PostgreSQL container,
project label, named volume, and host backing filesystem with the read-only
preflight below. Take a logical PostgreSQL backup and verify a restore in a
separate PostgreSQL 17 instance before changing Compose Location. The recorded
Coolify storage-volume backup was not restore-tested. If the database volume
or restorable backup cannot be established, stop and use a separate staging
resource with a distinct Compose project and volume.

### Operator hookup sequence and current boundary

1. Keep the existing app URL and Compose project. After the database-volume
   preflight and backup-restore check pass, the trial resource would use source
   branch `release`, base directory `/`, and Compose Location
   `/compose.coolify.media-trial.yaml`. Do not change the root Compose file or
   volume key. The trial file has no published admin-service ports; `web:8080`
   remains the public app target.
2. Verify the spare-drive mount on the Coolify host before setting
   `STREAMSPACE_MEDIA_ROOT`. The path must already exist because Compose sets
   `create_host_path: false`. Set `STREAMSPACE_MEDIA_UID` and
   `STREAMSPACE_MEDIA_GID` to the verified owner (both default to `1000`),
   then confirm the path is readable by those IDs. The current trial mounts
   `/media` read-only in Jellyfin, Sonarr, and Radarr. There are no indexers or
   download clients. This configuration cannot import or organize a title.
3. Keep the existing required app settings in Coolify's private environment:
   `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, `ADDON_ENCRYPTION_KEY`, and
   `CONDUIT_URL`. Keep `CONDUIT_BOOTSTRAP_MODE=manual` and leave
   `CONDUIT_BOOTSTRAP_TOKEN` unset after owner setup. Do not print or place
   secret values in shell history, screenshots, or notes.
4. Jellyfin browse/playback is opt-in. For a private Compose trial, the
   server-only values are `STREAMSPACE_JELLYFIN_URL=http://jellyfin:8096`,
   `STREAMSPACE_JELLYFIN_LIBRARY_ID`, and
   `STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON`; the last is keyed by Streamspace
   profile UUID and contains a distinct least-privilege Jellyfin `userId` and
   that user's `accessToken`. Set
   `STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP=true` only for this exact
   private service URL. Keep grants out of web/build arguments and browser
   settings. The player controls are separately compiled in with
   `STREAMSPACE_PRIVATE_JELLYFIN_PLAYBACK=true`; its default is `false`.
   `STREAMSPACE_PRIVATE_INGRESS_HOST` and
   `STREAMSPACE_PRIVATE_INGRESS_PORT` default empty, so the private listener
   does not start. Do not set them until a distinct private HTTPS ingress has
   been selected and verified.
5. The private playback path uses same-origin `/private/jellyfin/...`
   requests. A separate private HTTPS edge must serve the app from `web:8080`
   and route only `/private/jellyfin/` to `server:3101`; it must present a
   valid certificate for `streamspace.toby-sym.co.uk`. Private DNS on the
   enrolled LAN/device must resolve that hostname to the private edge, while
   public DNS keeps its existing app-only Cloudflare destination. The private
   edge is not included in the trial Compose file, and no provider, private
   route, certificate, or DNS answer is configured or verified here. Public
   Cloudflare traffic must continue to reach only the ordinary web/API route;
   public requests to the private path must return 404, including requests
   with forged forwarded headers. Never publish port 3101 or route video
   through the public Cloudflare Tunnel. Streamspace does not start a VPN.
   Ordinary Streaming must remain usable when private access is absent.
6. Internal service names are `jellyfin:8096`, `seerr:5055`, `sonarr:8989`,
   and `radarr:7878`, reachable only on the Compose network. The current server
   `compose.coolify.media-trial.yaml` passes Seerr settings only to the server;
   `STREAMSPACE_SEERR_REQUESTS_ENABLED=false` and an empty URL keep the profile
   link, search, status, and request routes disabled by default. For a private
   Compose test only, `STREAMSPACE_SEERR_URL=http://seerr:5055` requires the
   separate `STREAMSPACE_SEERR_ALLOW_PRIVATE_COMPOSE_HTTP=true` opt-in. No
   public HTTP Seerr URL is accepted. Request status, profile link, and writes
   use a linked non-admin profile session encrypted with
   `ADDON_ENCRYPTION_KEY`; no shared admin account is used for requests. Do not
   enable real acquisition or change this setting on production until the
   disposable browser acceptance gate is green. A running Seerr container
   alone does not enable the integration.

The viewer keeps the existing Streamspace login and active profile. Linking
Seerr is a separate per-profile provider link; it does not create a second
Streamspace account/login. Request submission uses that profile's linked
non-admin Seerr session, checks the provider identity and movie/TV request
permission, and sends only the confirmed title and (for TV) selected season
numbers. It does not send an admin identity or quota override. Seerr remains
responsible for its per-user/global request limits and duplicate decision;
Streamspace surfaces a generic rejection or duplicate result and never retries
an ambiguous write. The default remains off: do not set
`STREAMSPACE_SEERR_REQUESTS_ENABLED=true` until private service reachability,
profile links, and metadata egress are intentionally configured. Seerr resolves
catalogue metadata through TMDB, so a real request may contact that provider;
the disposable smoke replaces only the fixed metadata host with its local TLS
fixture and cannot prove live-provider behavior.

The branch-only Seerr import smoke uses the pinned disposable Seerr, Radarr,
Sonarr, and Jellyfin services on an internal-only Docker network. It signs in
with two disposable non-admin Seerr users linked to separate Streamspace
profiles. Its metadata hostnames resolve only to a local TLS fixture serving
fixed synthetic title IDs; no external metadata lookup or media acquisition
is made. The built Streamspace app submits one explicit Seerr request, checks
profile isolation and duplicate handling, and verifies Seerr created exactly
one matching Radarr movie. The smoke then generates a short H.264/AAC MP4,
places it in the disposable Radarr library, and asks Radarr to run its real
`ManualImport` command. It verifies the imported file hash, triggers Seerr's
Radarr scan, and checks that the same profile sees the title as available.
This proves a real disposable Seerr request and Radarr manual import with
local test data; it does not prove indexer/download-client acquisition or an
automatic Radarr search/import workflow.

The final browser stage uses the normal production-built Streamspace UI with
the exact Radarr-imported bytes in disposable Jellyfin. It checks mapped
profile Library browse, browser decode and seek, profile-scoped resume after
reload, and sign-out denial on a separate loopback-only private test entry.
Public entry remains unable to serve the private media route. This is local
CI evidence, not a Coolify deployment, a public/private DNS test, or physical
iPhone playback. The normal Coolify trial file remains safe by default:
Seerr request routes and private playback are off, and `/media` is read-only
with no indexers or download clients. Do not use that stack to claim an
import-capable setup.

For an owner-operated import trial, first keep `STREAMSPACE_SEERR_REQUESTS_ENABLED=false`
and confirm the current resource and data path. Seerr, Radarr, Sonarr, and
Jellyfin must resolve each other by their private Compose service names
(`seerr:5055`, `radarr:7878`, `sonarr:8989`, and `jellyfin:8096`). Connect
Seerr to the intended Arr service using its private URL and API key in Seerr's
private configuration; confirm the selected root folder and quality profile
are the intended ones. The current media trial mounts the host path read-only,
so a later locally generated/rights-cleared import requires a separately
approved temporary writable staging path for Radarr and a matching read-only
library path for Jellyfin. Do not change the live mount or add indexers or
download clients for this check. Only after a deliberate private service and
metadata-egress decision should the owner enable requests; users then link
their own non-admin Seerr session to each Streamspace profile in the app.
Keep the Streamspace login/profile as the only browser account and leave
Jellyfin playback disabled until the separate private HTTPS ingress and
profile grants are configured and verified.

For a later rights-cleared browser trial, sign in once to Streamspace, select a
mapped profile, open Library, play and seek the authorized item over the
private entry, reload and check that profile's resume, switch profiles and
verify independent progress, then sign out and confirm a later Range request
is denied. Separately verify Add to Library's profile-scoped read status. Keep
real request writes disabled until a supported profile-session/link lifecycle
and permission model is implemented and any metadata egress is explicitly
approved. Verify queue/import only after an authorized local item and private
Sonarr/Radarr destination exist; do not add indexers or download clients for
the synthetic test.

### Optional Jellyfin Library configuration

Current `main` constructs the profile-scoped Jellyfin adapter and registers
its authenticated routes when all required settings validate. The trial Compose
file passes those settings only to `server`, with empty defaults for URL,
library ID, and profile grants; private Compose HTTP defaults to `false`.
Unset values keep the integration disabled. When enabled, the Streamspace
Library can browse safe metadata for mapped profiles. Keep the grants JSON
only in the server's private environment or secret store:

```dotenv
STREAMSPACE_JELLYFIN_URL=https://jellyfin.example.invalid
STREAMSPACE_JELLYFIN_LIBRARY_ID=<authorized-library-id>
STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON={"<streamspace-profile-uuid>":{"userId":"<jellyfin-user-id>","accessToken":"<server-side-user-token>"}}
STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP=false
```

The grants value is a JSON object keyed by Streamspace profile UUID. Map each
profile to a distinct, least-privilege Jellyfin user and that user's token.
Never put this value in a browser setting, URL, screenshot, issue, or CI
variable. Private Compose HTTP is accepted only when explicitly set to
`true` with the exact service URL `http://jellyfin:8096` on a private
Compose network; keep it `false` for other URLs.

Partial, malformed, or unsafe optional Jellyfin settings disable only this
integration. The server logs a fixed setup category without logging raw
settings, account credentials, or tokens; ordinary sign-in and Streaming remain
available, and the Library preview reports Jellyfin as not configured. If a
configured profile grant is later rejected or expires, the preview shows a
generic unavailable state with Retry; replace the server-side grant after
checking that profile mapping. Jellyfin's capability endpoint returns only a
capability label; it does not return a media URL or required headers. The
default web build keeps private playback controls off, and the default public
API does not register the separate private listener. The private playback implementation has passed
disposable Chromium playback/seek and profile-resume checks, but no private
ingress or media-delivery route is enabled or verified on Coolify. This is not
evidence of physical iPhone Safari playback.

`compose.coolify.media-trial.yaml` is a separate, opt-in Compose definition.
The release `compose.yaml`, main `compose.coolify.yaml`, public route, and
normal database startup are unchanged. It has no Compose profiles or includes,
so Coolify only sees these services if an operator deliberately chooses this
file as the Docker Compose Location. Coolify documents Git-based Compose
locations and service/volume normalization; profile-selection behavior is not
assumed. This optional file exists on the current `release` and `main` refs.
No Coolify Compose Location or private-network setting was changed for this
trial.

The trial definition copies the deployed `postgres`, `server`, and `web`
service configuration and adds optional Jellyfin environment passthrough on
`server` only. A topology test compares the core resolved services with
`origin/release:compose.yaml`, checks the named database key remains
`streamspace-postgres`, and verifies placeholder grants render only in the
server environment. This is source/config evidence, not confirmation of
Coolify's effective project-prefixed volume. Before any live selection, inspect
the actual container mount and its host backing filesystem. Back up PostgreSQL
first.

Jellyfin, Seerr, Sonarr, and Radarr use explicit image tags and manifest-list
digests. The pinned images were checked for Linux amd64 and arm64 manifests.
Radarr uses the available stable LinuxServer tag `7.0.3.10918`; the newer
upstream release number did not have a matching stable LinuxServer image tag at
the time the pins were checked. Image pins can become stale; refresh them only
after reviewing upstream release notes and verifying the new image digests.

All four admin services have only Compose `expose` ports (8096, 5055, 8989,
7878) and no host `ports` or Coolify domains. They share the private Compose
network, but the Streamspace server/web services do not depend on them. Their
configuration volumes are separate. Jellyfin, Sonarr, and Radarr receive the
required `STREAMSPACE_MEDIA_ROOT` host path mounted read-only at `/media`; the
Compose bind uses `create_host_path: false`. Verify the spare-drive mount and
its ownership on the host before any trial, then set `STREAMSPACE_MEDIA_UID`
and `STREAMSPACE_MEDIA_GID` to the actual values. No spare-drive path is
assumed or recorded here. The config volumes are separate from the media
mount. The trial has no indexers or download clients configured. Jellyfin remains
disabled unless its profile-scoped server settings are supplied; the optional
services still have no public host ports. Read-only media access is
intentional: this stack cannot test media acquisition or organization.

Before any future owner-authorized trial:

1. Take and verify a fresh PostgreSQL backup, record the current release SHA,
   Compose path, domains, environment names, and configured storage. Never
   copy secret values into notes or shell output.
2. Identify the currently running server's Compose project from labels,
   then require exactly one Postgres container in that project. Inspect only
   mount metadata, never container environment values:
   ```bash
   PROJECT="$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' "$SERVER_CONTAINER_ID")"
   mapfile -t postgres_ids < <(docker ps --all --quiet \
     --filter "label=com.docker.compose.project=$PROJECT" \
     --filter "label=com.docker.compose.service=postgres")
   test "${#postgres_ids[@]}" -eq 1
   POSTGRES_CONTAINER_ID="${postgres_ids[0]}"
   DB_MOUNT_SOURCE="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Source}}{{end}}{{end}}' "$POSTGRES_CONTAINER_ID")"
   test -n "$DB_MOUNT_SOURCE"
   docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}type={{.Type}} name={{.Name}} source={{.Source}} destination={{.Destination}}{{end}}{{end}}' "$POSTGRES_CONTAINER_ID"
   findmnt -T "$DB_MOUNT_SOURCE"
   ```
   Confirm that named volume and backing filesystem are the expected ones.
   Then run the repository's read-only guard from the matching checkout. Supply
   the same private Compose interpolation file if Compose does not find it
   automatically; its contents are not printed:
   ```sh
   python3 scripts/preflight_coolify_volume_handoff.py \
     --current-container "$POSTGRES_CONTAINER_ID" \
     --candidate compose.coolify.media-trial.yaml \
     --env-file "$COOLIFY_COMPOSE_ENV_FILE"
   ```
   The command succeeds only if the selected live container is the sole
   Postgres container in that project and the candidate resolves to that same
   already-existing named volume. It does not create containers or volumes.
   It refuses missing/new or mismatched volumes, anonymous/bind mounts, stopped
   Postgres, and ambiguous containers. A refusal means stop; do not improvise
   volume names or retry with another Compose project. If this read-only check
   cannot establish identity, use a separate staging resource with a distinct
   project and volume instead.
3. Verify the spare drive is mounted at the intended host path and is readable
   by the pinned media containers. Set `STREAMSPACE_MEDIA_ROOT`, UID, and GID
   only in the resource's private environment. With the intended path held
   locally in `MEDIA_ROOT`, these checks reveal its mount and ownership without
   dumping Docker environment:
   ```sh
   findmnt -T "$MEDIA_ROOT"
   namei -l "$MEDIA_ROOT"
   stat -c '%A %a %u:%g %n' "$MEDIA_ROOT"
   ```
   Confirm the mount is the spare drive and the configured UID/GID can read it.
   The trial uses `create_host_path: false`; stop if the path is absent or
   unexpected. After startup, inspect only the Jellyfin mount record and confirm
   its source is this path, target is `/media`, and `RW=false`.
4. After explicit approval for the live resource change, use branch `main`,
   base directory `/`, and Compose Location
   `/compose.coolify.media-trial.yaml` on the existing resource if step 2
   positively confirmed the current database mapping. Keep its Compose project,
   volume key, secrets, and existing hostname; expose only `web:8080`. If the
   mapping is uncertain, use a separate staging resource with the same branch,
   base directory, and file path but a distinct Compose project and volume.
   Do not add domains or host ports for Jellyfin, Seerr, Sonarr, or Radarr; no
   private admin access path is verified. For a fresh trial database, use
   setup-token mode through the app's HTTPS route, then switch to manual mode
   and retire the token after owner creation. Do not trigger or authorize an
   automatic release deployment for this trial.
5. For a browse-only check, supply profile grants privately to the server and
   verify the logged-in profile sees only its allowed library; remove/expire a
   disposable grant and confirm safe unavailable behavior. No token belongs in
   the browser. This trial does not enable playback or prove an iPhone media
   path. Toby must choose and verify a delivery path on a real iPhone before
   iPhone playback is claimed.

Rollback is to restore the prior Compose Location and exact known-good release
definition, then verify that it reattaches to the same PostgreSQL volume and
that the original web route is healthy. Preserve the new service config
volumes during rollback for diagnosis or later reuse; do not remove all
volumes. If schema changes are ever made in a later trial, restore the matching
database backup before reopening the app. No live Coolify action, release push,
or deployment is authorized by this trial preparation.

Run the no-pull topology check with
`python3 scripts/test_coolify_media_trial.py`. The branch-only GitHub workflow also
checks Docker storage headroom, builds the app images, starts the pinned
services in a disposable project, then stops the four optional services and
checks the API and web entry point again. That smoke verifies service startup
and failure isolation only; it does not configure Jellyfin/Seerr, send a media
request, validate the spare drive, prove media playback, or test Coolify.

## References

- [Coolify Compose applications](https://coolify.io/docs/applications/builds/docker-compose)
- [Coolify automatic deployments](https://coolify.io/docs/applications/deployments/automatic-deployments)
- [Coolify manual Git webhooks](https://coolify.io/docs/applications/deployments/manual-webhooks)
- [Coolify networking](https://coolify.io/docs/core/networking-in-coolify)
- [Coolify Docker Compose service configuration](https://coolify.io/docs/services/configuration/docker-compose)
- [Coolify bind mounts](https://coolify.io/docs/core/persistent-storage/storage-mounts/bind-mounts)
- [Cloudflare Tunnel routing](https://developers.cloudflare.com/tunnel/concepts/routing/)
- [Cloudflare guidance for delivering videos](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/)
- [Cloudflare Service-Specific Terms](https://www.cloudflare.com/service-specific-terms-application-services/)
- [Portable profile format](portable-profile-format.md)
