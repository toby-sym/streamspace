# Local Streamspace smoke path

This path reuses the web app's focused Vitest tests and provides a local
Stremio-compatible fixture for a real browser check. It uses no personal add-on
URLs, credentials, remote streams, or checked-in media. Run it against a
disposable local Streamspace account and database.

## Pre-release checklist

Use this pass before promoting a tested web change. It assumes the locked
dependencies and the generated core/update artifacts are already available in
the checkout. Run setup once using the [development guide](development.md);
routine checklist runs use the local npm script and do not bootstrap or update
dependencies.

1. Confirm the intended branch and commit, and that the worktree has no
   unrelated changes.
2. From the repository root, run the combined focused regression set:

   ```sh
   npm --prefix apps/web run test:pre-release
   ```

   It runs each focused test file once: app startup and navigation; add-on,
   catalog, search and library states; profile switching; progress and Continue
   Watching; source lookup, player controls, tracks, and episode-end behavior.
   The Library return test uses a long synthetic result set at 320px and
   1280px, and checks that opening a title then using browser Back preserves
   the selected media filter, list scroll position, and keyboard focus.
   It includes the existing `player.test.tsx` and `progress-view.test.tsx`
   suites, which have intermittently failed collection in this runner with
   `Cannot read properties of undefined (reading 'config')`. Record that as a
   runner failure if it occurs; do not count a collection error as a product
   assertion failure or skip the suite.
3. Require all included tests to pass. Review any failure by the first failing
   suite and rerun only that focused slice when needed; keep the original
   combined-run result in the release notes/checkpoint.
4. If a local browser preview is available, use the phone-layout fixtures below
   for keyboard, touch, and rendered geometry checks. If it is unavailable,
   report that separately; the Vitest width fixtures only set a synthetic
   viewport and do not measure layout.
5. If a disposable local database and app are available, perform the direct
   source playback check below. It is optional for the automated suite and
   does not use an account or add-on outside that disposable setup.

The combined Vitest run uses mocked API and media responses. It cannot prove
third-party manifest CORS, browser codec support, actual decode/play/seek,
remote persistence, or the media request's network destination.
The Library width cases also use synthetic scroll dimensions; they do not
measure real browser layout.

### Targeted commands

Use these for diagnosis after the combined pass; they overlap with the files in
`test:pre-release` and are not additional required release runs:

| Command | Focus |
| --- | --- |
| `npm --prefix apps/web run test:smoke` | Add-on, catalog, profile, progress, search, and navigation smoke coverage |
| `npm --prefix apps/web run test:first-run-regression` | Sign-in/setup, first household, Home, and Library |
| `npm --prefix apps/web run test:session-recovery` | Session/bootstrap recovery and profile isolation during retry |
| `npm --prefix apps/web run test:progress-continuity` | Checkpoint identity and Continue Watching refresh |
| `npm --prefix apps/web run test:streaming-regression` | Source picker and player lifecycle |
| `npm --prefix apps/web run test:player-recovery` | Same-source retry and route back to source selection |

### Phone-layout browser fixtures

For player audio and subtitle track accessibility, the combined test includes
`player.test.tsx` and `subtitle-picker.test.tsx`; these cover labeled track
dialogs, keyboard shortcuts, focus return, selected audio state, and visible
focus indicators. When the local Vite preview is available, open
`http://localhost:5173/src/components/__fixtures__/player-responsive.html`.
The page places synthetic player fixtures in 320px and 390px iframes. Check
that both track panels fit, the page does not scroll horizontally, and the
close and subtitle-back controls are 32px square. The fixture supplies
synthetic track metadata and a deliberately nonexistent local media file; it
does not test decode/play/seek, third-party CORS, or remote network destinations.

The combined test also includes `player-series.test.tsx` and
`desktop-player.test.tsx` for end-of-episode controls. When the local preview is
available, open
`http://localhost:5173/src/components/__fixtures__/next-episode-accessibility.html`.
The two iframe fixtures show the next-episode card at 320px and 390px. Activate
**Dismiss** by pointer and **Watch now** with Enter; each fixture reports its
result in place. These fixtures use synthetic title data and do not load media.
The final-episode tests verify that no dead-end next action appears and the
title view returns at playback end.

## Real browser playback check

The fixture helper generates a 30-second color-and-tone MP4 in the system temp
directory, then serves a local manifest, catalog, metadata, stream, and media
file. Its HTTP server binds to loopback, allows local CORS requests, and serves
byte ranges. No generated media is added to the repository. FFmpeg with the
`libx264` encoder is needed for the generated fixture; an authorized local MP4
can be supplied instead.

1. Configure `.env` as described in the [development guide](development.md#environment),
   then start an isolated local database and app:

   ```sh
   docker compose -p streamspace-smoke -f compose.source.yaml -f compose.dev.yaml up -d postgres
   pnpm install --frozen-lockfile
   pnpm core:build
   pnpm --filter @conduit/updates build
   pnpm db:migrate
   pnpm dev
   ```

   Use a disposable local account/profile; do not connect to the hosted account.

2. In another terminal, run:

   ```sh
   node scripts/streamspace-smoke-addon.mjs --port 4174
   ```

   Copy the printed manifest URL into **Add-ons → Install from manifest**.
   Search for **Local Smoke Clip**, open it, then choose **Local generated
   video**.

3. In browser developer tools, confirm the media request goes directly to
   `http://127.0.0.1:4174/sample.mp4` and receives a successful response. Start
   playback, wait for the picture and tone, then seek forward and confirm it
   resumes. The media request should not pass through the Streamspace API or a
   reverse proxy.
4. To exercise source retry, stop the fixture server with Ctrl+C, choose
   **Refresh sources**, and confirm the unavailable-source message appears.
   Restart it on the same port and choose **Try again**. The local source should
   return.
5. Let the clip play long enough to save progress, then reload. Confirm the
   same profile's **Continue Watching** entry resumes, and a second disposable
   profile does not show that entry. On a narrow viewport, use touch to search,
   open the result, and choose its source; with a keyboard, verify focus enters
   the title dialog and browser Back closes the title before leaving Search.
6. Stop the local app and fixture server when finished. The fixture server
   removes its generated file on shutdown. Stop the isolated PostgreSQL service
   with the same Compose project name; stopping preserves its volume:

   ```sh
   docker compose -p streamspace-smoke -f compose.source.yaml -f compose.dev.yaml stop postgres
   ```

### Episode source recovery

To check recovery from a failed media response without losing a series episode,
start the series fixture on a free loopback port:

```sh
node scripts/streamspace-smoke-addon.mjs --scenario episode-recovery --port 4175
```

Install its printed manifest URL in the disposable profile, then search for
**Local Smoke Series** and open **Episode 1 — Recovery check**. Choose
**Intentionally failing local source** first. The local fixture returns HTTP
503; the player should offer **Retry this source** and **Choose another source**.
Choose **Choose another source**, confirm the episode source list still names
the same episode, then choose **Local generated video**. Confirm the video
decodes and seek forward. In browser developer tools, verify that
`http://127.0.0.1:4175/failed.mp4` failed and that the playable byte-range
request went directly to `http://127.0.0.1:4175/sample.mp4`.

This synthetic scenario checks the browser’s media error and alternate-source
path. It does not make the 503 source a broken add-on manifest, test a
third-party stream, or validate playback through a proxy. Browser codec support
still depends on the generated H.264/AAC fixture and the browser under test.

To use a local MP4 instead of generating one:

```sh
node scripts/streamspace-smoke-addon.mjs --port 4174 --video /path/to/authorized-test.mp4
```

The real-browser procedure checks one local HTTP source and the current browser
profile's progress behavior. It does not establish compatibility with a
third-party add-on, HTTPS hosting, all codecs, DRM, captions, or remote CORS
policies. Keep the source direct; this fixture is not a reason to proxy video
through a deployment tunnel.
