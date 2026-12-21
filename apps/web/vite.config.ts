import path from "node:path"
import { readFileSync } from "node:fs"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const privateJellyfinUiSmoke = process.env.STREAMSPACE_PRIVATE_JELLYFIN_UI_SMOKE === "1"
const privateJellyfinUiBuild = process.env.STREAMSPACE_PRIVATE_JELLYFIN_UI_BUILD === "1"
const privateJellyfinApiTarget = process.env.STREAMSPACE_PRIVATE_JELLYFIN_API_TARGET

if (privateJellyfinUiSmoke) {
  if (!privateJellyfinApiTarget) {
    throw new Error("The private Jellyfin UI smoke needs a loopback API target.")
  }
  const target = new URL(privateJellyfinApiTarget)
  if (target.protocol !== "https:" || target.hostname !== "127.0.0.1") {
    throw new Error("The private Jellyfin UI smoke API must be a loopback HTTPS listener.")
  }
}

export default defineConfig({
  optimizeDeps: { include: ["@conduit/updates"] },
  build: {
    commonjsOptions: { include: [/node_modules/, /packages\\/updates\\/dist/] },
    ...(privateJellyfinUiBuild
      ? {
          rollupOptions: {
            input: {
              app: path.resolve(__dirname, "index.html"),
              privateJellyfinLibrary: path.resolve(__dirname, "dev/private-jellyfin-library-smoke.html"),
            },
          },
        }
      : {}),
  },
  envDir: "../..",
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    ...(process.env.STREAMSPACE_PLAYBACK_SMOKE_NAMED_HOSTS === "1"
      ? { allowedHosts: ["streamspace.test"] }
      : {}),
    ...(process.env.STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_BRIDGE === "1"
      ? {
          // Test-only same-origin route. The target binds to runner loopback;
          // this proxy is never part of a production build or app server.
          proxy: {
            "/__fixture/jellyfin/fixture.mp4": "http://127.0.0.1:3005",
          },
        }
      : {}),
    ...(privateJellyfinUiSmoke
      ? {
          // This dev-only test page proxies to a separately bound loopback TLS
          // app. The target is validated above; no forwarded header establishes
          // trust and this is not included in production app wiring.
          proxy: {
            "/api": { target: privateJellyfinApiTarget, secure: false },
            "/v1": { target: privateJellyfinApiTarget, secure: false },
            "/private/jellyfin": { target: privateJellyfinApiTarget, secure: false },
            "/test-only/active-profile": { target: privateJellyfinApiTarget, secure: false },
          },
        }
      : {}),
    ...(process.env.STREAMSPACE_PLAYBACK_SMOKE_TLS_KEY &&
    process.env.STREAMSPACE_PLAYBACK_SMOKE_TLS_CERT
      ? {
          https: {
            key: readFileSync(process.env.STREAMSPACE_PLAYBACK_SMOKE_TLS_KEY),
            cert: readFileSync(process.env.STREAMSPACE_PLAYBACK_SMOKE_TLS_CERT),
          },
        }
      : {}),
    fs: {
      allow: [path.resolve(__dirname, "../..")],
    },
  },
  test: {
    setupFiles: ["./test-setup.mjs"],
  },
})
