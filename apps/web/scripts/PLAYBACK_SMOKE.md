# Local browser playback smoke

This dev-only flow uses a generated thirty-second H.264/AAC test pattern, a synthetic account/API, a local add-on endpoint, and a separate local media endpoint. It does not use a real profile, public add-on, or credentials. The progress API returns disposable success acknowledgements only; it does not record or persist checkpoints. Its per-video GET returns `{ item: null }`, and its operation POST returns `{ accepted: true, generation: 1, revision: 1 }`.

The API fixture preloads a synthetic add-on record. This checks its manifest-backed catalog, metadata and stream responses through the current UI, but it does not exercise the add-on installation form.

From `apps/web`, start the fixture servers in one terminal:

```sh
node scripts/playback-smoke-servers.mjs
```

In another terminal, start the web app:

```sh
node node_modules/vite/dist/vite/bin/vite.js --host 0.0.0.0 --port 3000 --strictPort
```

Open `http://localhost:3000/playback-smoke.html` in a browser. Search for `local playback smoke`, open **Local Playback Smoke Series**, choose its episode, then choose **Generated H.264/AAC HTTP fixture**. Wait for the player to advance, then use the **Seek** slider or its arrow keys and confirm the displayed position changes. Stop both fixture servers and Vite with Ctrl+C; the generated clip is removed when the fixture server exits.

The repeatable Chromium browser check is `node scripts/playback-browser-smoke.mjs` from this directory, after the repository's frozen dependency install. It generates a disposable localhost TLS certificate and media clip, launches Vite, the synthetic API/add-on/media fixtures, and headless Chrome, then follows Search → title → episode → source through the actual web player. It asserts H.264/AAC decode and advancing playback, seeks to ten seconds, and confirms the media element's current source remains on the separate fixture origin. It then selects an HTTP-only source from the HTTPS app and checks the rendered mixed-content recovery message does not reveal the source URL. CI runs this check from the existing quality workflow. The test requires `openssl`, `ffmpeg`, and a Chrome/Chromium binary.

The existing `playback-compatibility` and player component tests separately assert unsupported-format/decode guidance and its difference from mixed-content guidance. The browser smoke does not force a codec failure or claim that every browser can decode every container. CI currently runs this browser path in Chromium; a WebKit binary/provider is not configured. This is not a physical iPhone Safari test.

The fixture server logs destinations separately:

- `127.0.0.1:3003`: synthetic app API and auth responses.
- `127.0.0.1:3002`: local add-on manifest, catalog, metadata, and stream listing.
- `127.0.0.1:3001`: direct MP4 requests, including byte-range requests when the browser asks for them.

The source-selection flow proves the app passed the local source to the player. Actual playback requires the browser to support H.264/AAC. Confirm decode by observing the video reach `readyState >= 2`, `paused === false`, nonzero `videoWidth`/`videoHeight`, and an advancing `currentTime`; confirm seek by checking that `currentTime` changes after moving the slider. A source URL or player dialog alone is not proof of playback. No production server or media proxy is involved. This verifies local-browser decoding and a UI seek against a buffered fixture, not third-party host CORS, codec, range-seek, or account-persistence behavior.
