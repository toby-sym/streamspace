// Dev-only browser entry for scripts/addon-install-smoke-servers.mjs.
export {}
localStorage.setItem("conduit:server-url", "http://127.0.0.1:3004")
window.history.replaceState({}, "", "/")
await import("../main")
