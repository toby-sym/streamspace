// Dev-only browser entry for scripts/playback-smoke-servers.mjs.
export {}
const fixtureProtocol = location.protocol
const fixtureQuery = new URLSearchParams(location.search)
const requestedApiHost = fixtureQuery.get("apiHost")
if (
  requestedApiHost &&
  requestedApiHost !== "localhost" &&
  requestedApiHost !== "127.0.0.1"
) {
  throw new Error("The playback smoke API host must be loopback.")
}
const fixtureApiHost =
  requestedApiHost ??
  (fixtureQuery.get("tls") === "1" ? "api.streamspace.test" : "127.0.0.1")
localStorage.setItem("conduit:server-url", `${fixtureProtocol}//${fixtureApiHost}:3003`)
window.history.replaceState({}, "", "/")
await import("../main")
