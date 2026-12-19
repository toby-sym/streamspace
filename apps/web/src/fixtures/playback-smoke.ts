// Dev-only browser entry for scripts/playback-smoke-servers.mjs.
export {}
const fixtureProtocol = location.protocol
localStorage.setItem("conduit:server-url", `${fixtureProtocol}//127.0.0.1:3003`)
window.history.replaceState({}, "", "/")
await import("../main")
