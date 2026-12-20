# Local browser playback smoke

This dev-only flow uses a generated thirty-second H.264/AAC MP4 and a remuxed HLS playlist with transport-stream segments, a synthetic signed-in session/API, a local add-on endpoint, and a separate local media endpoint. It does not use a real account, public add-on, or credentials. Progress writes are held in memory for the lifetime of the fixture server and keyed by synthetic profile and video; they are discarded when the server exits. This lets the browser smoke exercise the normal app progress API without standing in for durable production storage.

The API fixture preloads a synthetic add-on record. This checks its manifest-backed catalog, metadata and stream responses through the current UI, but it does not exercise the add-on installation form.

From `apps/web`, start the fixture servers in one terminal:

```sh
node scripts/playback-smoke-servers.mjs
```

In another terminal, start the web app:

```sh
pnpm dev --host 0.0.0.0 --port 3000 --strictPort
```

Open `http://localhost:3000/playback-smoke.html` in a browser. Search for `local playback smoke`, open **Local Playback Smoke Series**, choose its episode, then choose **Generated H.264/AAC HTTP fixture**. Wait for the player to advance, then use the **Seek** slider or its arrow keys and confirm the displayed position changes. Stop both fixture servers and Vite with Ctrl+C; the generated clip is removed when the fixture server exits.

The repeatable Chromium browser check is `node scripts/playback-browser-smoke.mjs` from this directory, after the repository's frozen dependency install. It generates a disposable localhost TLS certificate plus MP4 and HLS fixtures, launches Vite, the synthetic API/add-on/media fixtures, and headless Chrome, then follows Search → title → episode → source through the actual web player. It asserts H.264/AAC decode and advancing playback for both the MP4 and HLS source, seeks to ten seconds in each, confirms the MP4 media element stays on the separate fixture origin, and verifies that the HLS playlist and segments are fetched directly from that origin. It then selects an HTTP-only source from the HTTPS app and checks the rendered mixed-content recovery message does not reveal the source URL. Finally, it plays and seeks the MP4, pauses to save through the app's profile-scoped progress API, reloads the page, checks same-profile resume with the saved source and position, then switches to a second synthetic profile and verifies it has no saved item and does not autoplay. CI runs this check from the existing quality workflow. The test requires `openssl`, `ffmpeg`, and a Chrome/Chromium binary.

The player selects native HLS when `canPlayType` reports support; otherwise it uses hls.js where Media Source Extensions are available. Capability tests cover both native-support responses, and the Chromium browser smoke exercises the hls.js HLS route. The existing `playback-compatibility` and player component tests separately assert unsupported-format/decode guidance and its difference from mixed-content guidance. The browser smoke does not force a codec failure or claim that every browser can decode every container. CI currently runs this browser path in Chromium; neither a WebKit binary nor provider is configured in this workspace or CI. This does not verify native HLS in desktop WebKit or physical iPhone Safari.

## Physical iPhone Safari checklist

Run this only against a test Streamspace instance and a disposable profile. The app, add-on fixture, and generated media must be reachable from the iPhone over HTTPS with certificates trusted by iOS. The media fixture should be generated H.264/AAC MP4, return `Content-Type: video/mp4`, support byte ranges, and allow the test app origin through CORS. Do not use production accounts, private add-on URLs, or signed real media links.

1. In iPhone Safari, sign into the disposable profile, search for the synthetic title, select its episode and the known HTTPS fixture source.
2. Confirm the MP4 picture appears, playback advances, and seeking moves to a later timestamp. Then select the HLS fixture and confirm native Safari playback advances and seeks. Using Safari Web Inspector from a Mac, confirm each playlist/segment or MP4 request goes directly to the fixture host rather than through the app/API origin.
3. Select the HTTP-only fixture and confirm Streamspace explains mixed content or HTTPS upgrade failure. Confirm no source URL or token is exposed in the error message.
4. Try a separate authorized clip in a container/codec unsupported by that iOS version. Record the iOS/Safari version and clip's container/codecs; distinguish decode failure from a network/CORS/range failure.

Record whether decode, seek, direct request destination, mixed-content guidance, and unsupported-format guidance each passed. Chromium and WebKitGTK results do not substitute for this physical Safari check.

The fixture server logs destinations separately:

- `127.0.0.1:3003`: synthetic app API and auth responses.
- `127.0.0.1:3002`: local add-on manifest, catalog, metadata, and stream listing.
- `127.0.0.1:3001`: direct MP4 requests, including byte-range requests when the browser asks for them.

The source-selection flow proves the app passed the local source to the player. Actual playback requires the browser to support H.264/AAC. Confirm decode by observing the video reach `readyState >= 2`, `paused === false`, nonzero `videoWidth`/`videoHeight`, and an advancing `currentTime`; confirm seek by checking that `currentTime` changes after moving the slider. A source URL or player dialog alone is not proof of playback. No production server or media proxy is involved. The progress check verifies the web app's profile-scoped API write/read and same-session reload against an in-memory fixture, not durable database storage or production account persistence. It also does not verify third-party host CORS, codec, or range-seek behavior.
