# Local Streamspace smoke path

This path reuses the web app's focused Vitest tests and provides a local
Stremio-compatible fixture for a real browser check. It uses no personal add-on
URLs, credentials, remote streams, or checked-in media. Run it against a
disposable local Streamspace account and database.

## Focused automated checks

From the repository root, install the locked dependencies and build the WASM
core and updates package required by the web test setup:

```sh
pnpm install --frozen-lockfile
pnpm core:build
pnpm --filter @conduit/updates build
pnpm --filter @conduit/web test:smoke
```

With dependencies already installed, the same package script can also be run
without pnpm's workspace bootstrap:

```sh
npm --prefix apps/web run test:smoke
```

Run the focused player failure-recovery regression separately:

```sh
npm --prefix apps/web run test:player-recovery
```

For checkpoint identity and the Continue Watching refresh, run:

```sh
npm --prefix apps/web run test:progress-continuity
```

This synthetic regression saves a checkpoint, changes episode and profile,
then verifies the final save retains the original episode, profile, metadata,
and source. It checks that a page-leave event before the new episode reports
progress does not leak the previous position into the new profile. A later
checkpoint appears in the correct profile's Continue Watching list with its
resume position, while another profile remains empty. API responses and media
are mocked; this does not test remote persistence or actual playback.

`test:smoke` runs only the focused add-on, catalog, profile, progress, search,
and app-navigation tests. They cover manifest installation through a mocked
manifest and API, empty and unavailable catalog recovery, source lookup failure
and retry, keyboard focus, browser Back, search/title restoration, and profile
progress-outbox recovery. The Continue Watching view's existing tests are
outside this short command; the manual procedure below checks resume and
profile separation in the app.

For the first-run owner, household, Home, and Library flows, run:

```sh
npm --prefix apps/web run test:first-run-regression
```

It checks the sign-in waiting state, owner setup guidance and masked token
field, labeled household setup fields, and the empty Home and Library routes
to add-on installation. The narrow viewport cases set synthetic 320px and
390px window widths and verify focusability and navigation; they do not
measure rendered phone geometry.

For session recovery and profile isolation while a request is retrying, run:

```sh
npm --prefix apps/web run test:session-recovery
```

This synthetic app-level check covers browser session startup retry, a failed
household bootstrap recovering into the app shell, and switching profiles
while the first profile's add-on retry is pending. A focused Home error-state
test verifies that catalog retry has a pending state and returns to the loaded
view after a synthetic success. The checks confirm the second profile stays
empty and primary navigation remains active before and after the pending
request completes. Responses are mocked; they do not verify a live server or
browser layout geometry.

These Vitest checks mock network and media APIs. They do not prove third-party
manifest CORS, browser codec support, actual Streamspace decode/play/seek, or
that a remote server persists a user's progress. The current runner also intermittently
fails to collect the broader `player.test.tsx` and `progress-view.test.tsx`
files with `Cannot read properties of undefined (reading 'config')`; those
existing suites remain in the full web test command and are not disabled.

For the source-picker and player lifecycle matrix, run:

```sh
npm --prefix apps/web run test:streaming-regression
```

This focused command checks add-on source failure and retry, stale source
responses across episode changes, recovery from stale external-player errors,
profile switching while a title is open, and the existing player and series
playback regressions. Its responses are synthetic; use the local fixture steps
below for a real browser and media decode check when the local app and database
are available.

For player audio and subtitle track accessibility, run:

```sh
(cd apps/web && ./node_modules/.bin/vitest run src/components/player.test.tsx src/components/subtitle-picker.test.tsx)
```

This covers labeled track dialogs, keyboard shortcuts, focus entering and
returning from a dialog, selected audio state, and visible focus indicators. For
a rendered phone-layout check, start the web dev server with `pnpm --filter
@conduit/web dev -- --host 0.0.0.0 --port 5173` and open
`http://localhost:5173/src/components/__fixtures__/player-responsive.html`. The
page places synthetic player fixtures in 320px and 390px iframes. Check that
both track panels fit, the page does not scroll horizontally, and the close and
subtitle-back controls are 32px square. The fixture supplies synthetic track
metadata and a deliberately nonexistent local media file: it does not test
manifest installation, media decode/play/seek, third-party CORS, or remote
network destinations.

For end-of-episode controls, run:

```sh
(cd apps/web && ./node_modules/.bin/vitest run src/components/player.test.tsx src/components/player-series.test.tsx src/components/desktop-player.test.tsx)
```

The tests cover the next-title accessible label, final-episode skip-action
absence while keeping the episode list available, manual advance, and dismissing
the autoplay countdown. For a real browser
layout and keyboard check, start the web app and open
`http://localhost:5173/src/components/__fixtures__/next-episode-accessibility.html`.
The two iframe fixtures show the next episode card at 320px and 390px. Activate
**Dismiss** by pointer and **Watch now** with Enter; each fixture reports its
result in place. The card and its local callback use synthetic title data and
do not load or decode media. The real final-episode flow hides the next action
when none is available and returns from playback to the title page at end.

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

To use a local MP4 instead of generating one:

```sh
node scripts/streamspace-smoke-addon.mjs --port 4174 --video /path/to/authorized-test.mp4
```

The real-browser procedure checks one local HTTP source and the current browser
profile's progress behavior. It does not establish compatibility with a
third-party add-on, HTTPS hosting, all codecs, DRM, captions, or remote CORS
policies. Keep the source direct; this fixture is not a reason to proxy video
through a deployment tunnel.
