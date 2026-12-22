import path from "node:path"
import { readFileSync } from "node:fs"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const jellyfinBrowseSmokeBuild = process.env.STREAMSPACE_JELLYFIN_BROWSE_SMOKE_BUILD === "1"

export default defineConfig({
  optimizeDeps: { include: ["@conduit/updates"] },
  build: {
    commonjsOptions: { include: [/node_modules/, /packages\\/updates\\/dist/] },
    ...(jellyfinBrowseSmokeBuild
      ? {
          rollupOptions: {
            input: {
              app: path.resolve(__dirname, "index.html"),
              jellyfinBrowseLibrary: path.resolve(__dirname, "dev/jellyfin-browse-library-smoke.html"),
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
