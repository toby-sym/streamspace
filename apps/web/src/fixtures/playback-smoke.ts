// Dev-only browser entry for scripts/playback-smoke-servers.mjs.
export {}
localStorage.setItem("conduit:server-url", "http://127.0.0.1:3003")
window.history.replaceState({}, "", "/")
await import("../main")
