# Streamspace

Streamspace is a self-hosted film and television library, built as
a personal fork of [Conduit](https://github.com/davidvanderklay/conduit). Browse
catalogs from Stremio-compatible add-ons, keep profile-specific libraries and
watch progress, and choose a source when you play a title.

The web player requests compatible media directly from the selected source. It
does not provide streams or proxy video by default. Playback depends on the
source's availability, HTTPS, CORS and range support, the browser's codecs, and
the media format.

## Preview

![Streamspace Home on desktop with a synthetic profile, Continue Watching, and fictional series artwork.](docs/assets/screenshots/web-home.png)

![Streamspace add-on setup on a phone, with synthetic Sample Cinema capabilities and profile controls.](docs/assets/screenshots/web-addons-mobile.png)

These are captures of the current web components running locally with synthetic
fixture data and generated artwork. They contain no personal account or live
add-on data. They show interface states only; they do not demonstrate live
add-on access or third-party media playback.

## Project status

- The `release` branch currently points to
  [905061c](https://github.com/toby-sym/streamspace/commit/905061c1e0fe15352d458056c1bd1f3bee2804a8),
  a source-build baseline with the bundled Dockerfile frontend fix. A later
  [candidate image-build run](https://github.com/toby-sym/streamspace/actions/runs/50322807948)
  for [`6c321fa`](https://github.com/toby-sym/streamspace/commit/6c321fa0a17963fcb6ac85b09342e51c2ae0abf4)
  passed Compose validation and built both images. That candidate's Dockerfile
  blob matches release, but the run did not publish images to a registry. This
  is a branch update, not a GitHub Release.
- The release baseline keeps Conduit's upstream application code and adds the
  fork's source-built Compose and Docker configuration. Later Streamspace
  branding and product changes remain on [`main`](https://github.com/toby-sym/streamspace/tree/main)
  and are not part of this release baseline.
- An earlier Coolify deployment attempt failed during the build stage. Toby
  authorized one retry by pushing `905061c` and reported auto-deploy enabled;
  the result and live resource were not independently verified here.

The highest-priority remaining gaps are:

- The release baseline still uses Conduit's upstream application UI; the
  Streamspace branding and product work on `main` has not been reviewed or
  promoted.
- No successful live-app acceptance has checked first-owner setup, profile
  continuity, hosted profile-export compatibility, add-on manifest/source
  listing, or direct browser decode and seek. The image build and synthetic
  screenshots do not establish those behaviors.
- The Coolify hostname/TLS route and runtime secrets remain unverified. No
  successful live deployment or public-route check has been verified.

## What it includes

- Household profiles with separate libraries, history, and Continue Watching
- Stremio-compatible add-on installation, catalog browsing, search, and source
  selection
- Browser playback directly from a compatible selected source
- Local account setup and portable profile export and import
- Web, desktop, and mobile client code inherited from Conduit; Streamspace
  release packaging for those clients is not published

Add-ons and media sources are configured by the instance owner or profile
holder. Streamspace does not bundle add-ons or media. Browser compatibility
varies by source, CORS policy, codecs, and range-request support; see
[media compatibility](docs/media-compatibility.md).

## Development

The repository's development guide covers the Nix shell, local database,
individual apps, and test commands. A typical web development setup is:

```sh
nix develop
cp .env.example .env
docker compose -f compose.source.yaml -f compose.dev.yaml up -d postgres
pnpm install
pnpm core:build
pnpm --filter @conduit/updates build
pnpm db:migrate
pnpm dev
```

The web client runs at `http://localhost:5173`; the API runs at
`http://localhost:3000`. Some workspace package names and inherited guides
still use the upstream Conduit name. See the
[development guide](docs/development.md) for prerequisites and details.

## Data and migration

Profile export and import can carry library entries, watch progress, add-on
configuration, and profile settings within the documented schema. Account
credentials, household membership, server keys, and media files are not part of
an export. Add-on URLs and saved source references can contain private values;
handle exports like passwords. Read the [portable profile format](docs/portable-profile-format.md)
before migrating any profile.

## Upstream and license

Streamspace is a fork of [Conduit](https://github.com/davidvanderklay/conduit).
The upstream project and its contributors retain their attribution; this
repository preserves the upstream notices and third-party license files.
Server, web, desktop, and most other components are licensed under the MIT
License in [`LICENSE`](LICENSE). The Apple mobile application has a separate
GPLv3 license boundary documented in
[`apps/mobile/iosApp/LICENSE`](apps/mobile/iosApp/LICENSE). See
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) for dependency notices.
