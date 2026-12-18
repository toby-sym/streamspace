# Local add-on installation smoke

This repeatable browser flow uses a synthetic API and two local manifest fixtures. No real profile, third-party add-on, credential, or live server is involved. The API server is mocked and keeps installed records in memory; restarting it resets the list. The manifest server is also mocked.

From `apps/web`, start the fixture servers in one terminal:

```sh
node scripts/addon-install-smoke-servers.mjs
```

In another terminal, start the web app:

```sh
node node_modules/vite/dist/vite/bin/vite.js --host 0.0.0.0 --port 3000 --strictPort
```

Open `http://localhost:3000/addon-install-smoke.html`, select **Add-ons**, and use **Enter** from the manifest field to submit each URL:

1. `http://127.0.0.1:3005/invalid-manifest.json` returns JSON with an empty version. Expect a concise invalid-manifest alert, no install, and no URL in the message.
2. `http://127.0.0.1:3005/manifest.json` installs **Local Manifest Fixture**. Confirm its Installed card shows catalog count, Search, Metadata, Movies and Series playback, and Subtitles.
3. Submit that same URL again. The API mock mirrors the server's upsert by URL: the list keeps one card, refreshes its manifest, and re-enables it. Expect the duplicate-specific success notice.
4. `http://127.0.0.1:3005/transient-manifest.json` returns HTTP 503 once. Expect a retryable alert without the URL; submit it again to receive **Recovered Manifest Fixture** in Installed.

The mock API and manifest server log only local request paths, never query strings or request bodies. The API returns these fixture paths to the app: `/api/auth/get-session`, `/v1/bootstrap`, and `/v1/profiles/<fixture-profile>/addons`. This checks the client install flow, response parsing, capability summary, duplicate feedback, and recovery in the web UI; it does not test the production API, database, add-on installation security policy, or persistence.

Keyboard submission was checked using Enter. The visible browser window was resized to a 500px viewport and showed stacked install controls, readable capability chips, and no horizontal document overflow. The managed browser blocks DevTools and its automation wrapper has no viewport-resize method here, so this run did not verify exact 320px or 390px widths.
