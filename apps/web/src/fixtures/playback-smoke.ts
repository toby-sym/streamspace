// Dev-only browser entry for scripts/playback-smoke-servers.mjs.
export {}
const fixtureProtocol = location.protocol
const fixtureApiHost = new URLSearchParams(location.search).get("tls") === "1"
  ? "api.streamspace.test"
  : "127.0.0.1"
localStorage.setItem("conduit:server-url", `${fixtureProtocol}//${fixtureApiHost}:3003`)
localStorage.setItem("conduit.device-preferences.v1", JSON.stringify({ autoSelectSavedStreams: true }))
window.history.replaceState({}, "", "/")
await import("../main")
