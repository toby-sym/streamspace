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

- The [`release` branch](https://github.com/toby-sym/streamspace/tree/release)
  currently points to [`5e88cec`](https://github.com/toby-sym/streamspace/commit/5e88ceca18db4a0113fa05caaaffca50b34e5ab1).
  `main` and `release` are maintained separately because the release branch
  carries different Compose, Docker, deployment-guide, and workflow files.
  Do not merge the entire `main` tree into `release` without preserving those
  deployment files.
- The fork's prior [candidate image-build run](https://github.com/toby-sym/streamspace/actions/runs/50322807948)
  for [`6c321fa`](https://github.com/toby-sym/streamspace/commit/6c321fa0a17963fcb6ac85b09342e51c2ae0abf4)
  passed Compose validation and built both images. It did not publish images
  to a registry. This build result does not establish the current live
  Coolify deployment status; Toby later reported the public route working, but
  this workspace has not independently checked it.

The highest-priority remaining gaps are:

- No successful live-app acceptance has checked first-owner setup, profile
  continuity, hosted profile-export compatibility, add-on manifest/source
  listing, or direct browser decode and seek. The image build and synthetic
  screenshots do not establish those behaviors.
- Live Coolify runtime behavior and production runtime secrets remain
  unverified here. Toby's report that the public route works is not a runtime
  acceptance test.

## What it includes

- Household profiles with separate libraries, history, and Continue Watching
- Stremio-compatible add-on installation, catalog browsing, search, and source
  selection
- Browser playback directly from a compatible selected source
- Local account setup and portable profile export and import
- Native Android and iOS clients remain based on Conduit's upstream apps.
  Fork-scoped GitHub Actions build sideload APK and unsigned IPA artifacts;
  see the [mobile build guide](docs/mobile-development.md).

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
