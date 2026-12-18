# Streamspace Coolify deployment runbook

This runbook prepares a source-built Streamspace deployment. It does not
activate a live deployment. The source-built deployment definition is
`compose.coolify.yaml` on `main`. For a future reviewed release, that definition
must be installed as the release branch's root `compose.yaml`. The current
`release` branch remains at untouched upstream baseline
`33c05130f20fcf255b63a0ba33fb095d40a360ab`; its root Compose file points to
upstream images, so it is not ready for Coolify.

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

## Candidate build preflight

The current source-built proposal is `feature/streamspace-release-compose` at
`c77c6abee91f5ec47fed9255f19b72fe7e37f33d`. It is an unbuilt proposal, not a
release-cleared commit. The branches have diverged: 39 commits on current
`main` are absent from this candidate, and it also contains four candidate-only
commits. Its root `compose.yaml` requires `CONDUIT_BOOTSTRAP_TOKEN` even in
manual mode, so the documented post-setup state (token removed) fails Compose
interpolation. Refresh and review the candidate from current `main`, install
the fork-safe Compose file as its root `compose.yaml`, fix this token handling,
and update the pinned SHA below before any release build. Do not promote this
proposal as-is.

Run the following from a clean Linux checkout on a sufficiently provisioned,
isolated builder. Replace the pinned SHA only after the candidate is refreshed
and reviewed. These interpolation values are disposable placeholders; do not
source `.env` or Coolify secrets. `--env-file /dev/null` prevents Compose from
loading a local `.env` file.

```sh
set -euo pipefail
CANDIDATE_REF=feature/streamspace-release-compose
CANDIDATE_SHA=c77c6abee91f5ec47fed9255f19b72fe7e37f33d
git fetch origin "refs/heads/$CANDIDATE_REF:refs/remotes/origin/$CANDIDATE_REF"
test "$(git rev-parse "origin/$CANDIDATE_REF")" = "$CANDIDATE_SHA"
test -z "$(git status --porcelain)"
git checkout --detach "$CANDIDATE_SHA"
test "$(git rev-parse HEAD)" = "$CANDIDATE_SHA"
test -z "$(git status --porcelain)"

compose_preflight() {
  env -u CONDUIT_BOOTSTRAP_TOKEN \
    -u TRAKT_CLIENT_ID -u TRAKT_CLIENT_SECRET -u SIMKL_CLIENT_ID \
    POSTGRES_PASSWORD=compose-preflight-only \
    BETTER_AUTH_SECRET=compose-preflight-only \
    ADDON_ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
    CONDUIT_URL=https://streamspace.example.invalid \
    CONDUIT_BOOTSTRAP_MODE=manual \
    STREAMSPACE_RELEASE_VERSION=development \
    docker compose --env-file /dev/null -f compose.yaml "$@"
}

# Offline model/interpolation validation. The current pinned proposal fails
# here because it still requires the retired bootstrap token.
compose_preflight config --quiet

# Print only the resolved service topology; never print the full config.
compose_preflight config --format json |
  jq -r '.services | to_entries[] |
    [.key, (.value.build.target // .value.image // "-"),
     ((.value.expose // []) | map(tostring) | join(",")),
     ((.value.ports // []) | map(tostring) | join(",")),
     ((.value.depends_on // {} | keys) | join(","))] | @tsv'
compose_preflight config --volumes

# This prints build definitions but does not build images.
compose_preflight build --print server web >/dev/null

# Run only on the isolated builder after the offline checks pass.
# Keep these separate so each required image build has its own result.
compose_preflight build server
compose_preflight build web

# Record these outputs with the candidate SHA and private build-log locations.
sha256sum compose.yaml Dockerfile
docker version --format 'client={{.Client.Version}} server={{.Server.Version}}'
docker compose version
docker buildx version
docker buildx ls
df -h .
compose_preflight images -q server
compose_preflight images -q web
```

The expected topology is `postgres` using `postgres:17-alpine`, `server`
built from Dockerfile target `server` and exposed only on `3000`, and `web`
built from target `web-coolify` and exposed only on `8080`. No service should
publish a host port; the named database volume is `streamspace-postgres`.
PostgreSQL is pulled, not one of the two source image builds. A successful
`config`, a `build --print`, or a partial image build is not a passed full
build.

Before release can advance, record the candidate branch and full SHA, a clean
checkout, and hashes of `compose.yaml` and `Dockerfile`; the quiet config exit
status and redacted topology; and separate successful `server` and `web` build
results from that same SHA. Record the builder name and platform from
`docker buildx ls`, Docker/Compose/Buildx versions, available storage, local
image IDs, and private build-log locations. Also record the reviewed
workflow/permissions and image targets, the
starting and proposed `release` SHAs, and independent confirmation that a
release ref update cannot trigger a deployment. Keep all runtime secrets and
BuildKit secret contents out of the record. If the candidate SHA changes, a
check fails, or the deployment trigger cannot be verified, stop without moving
`release`.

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

- Keep GitHub Actions disabled until the repository owner reviews and enables
  the fork-only workflows. `release` still contains the untouched upstream
  workflow files, so enabling Actions while that baseline remains on `release`
  could run inherited jobs. The fork-safe CI changes on `main` do not sanitize
  those workflows in the separate baseline branch.
- Keep Coolify auto-deploy and production webhooks untouched until verified.
  Their live resource state has not been independently checked from this
  workspace; do not infer that they are disabled from repository settings.
  Before any `release` ref update, verify the exact Coolify resource and confirm
  that updating `release` cannot deploy automatically. If Toby later chooses
  automatic deployment, use a GitHub-App integration or a manual GitHub
  **push** webhook only after the release branch contains reviewed fork-safe
  deployment files and the target instance/host is verified. Pin Coolify to
  `release`; verify a push to `main` or a topic branch does not deploy. For a
  manual webhook, keep TLS verification enabled and keep its secret out of
  this repository.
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
