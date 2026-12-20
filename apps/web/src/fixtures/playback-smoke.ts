// Dev-only browser entry for scripts/playback-smoke-servers.mjs.
export {}
const fixtureProtocol = location.protocol
const fixtureApiHost = new URLSearchParams(location.search).get("tls") === "1"
  ? "api.streamspace.test"
  : "127.0.0.1"
localStorage.setItem("conduit:server-url", `${fixtureProtocol}//${fixtureApiHost}:3003`)
localStorage.setItem("conduit.device-preferences.v1", JSON.stringify({ autoSelectSavedStreams: true }))
if (new URLSearchParams(location.search).get("expired") === "1") {
  const response = await fetch(`${fixtureProtocol}//${fixtureApiHost}:3003/fixture-control/expired-resume`, {
    method: "POST",
  })
  if (!response.ok) throw new Error("Could not enable the local expired-source fixture.")
}
window.history.replaceState({}, "", "/")
await import("../main")
