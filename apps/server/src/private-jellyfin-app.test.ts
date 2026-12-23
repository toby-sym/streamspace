import { describe, expect, it } from "vitest"
import type { Config } from "./config.js"
import type { Database } from "./db/index.js"
import { buildPrivateJellyfinApp } from "./private-jellyfin-app.js"

describe("private Jellyfin app startup", () => {
  it("does not build or listen on the private entrypoint by default", async () => {
    await expect(
      buildPrivateJellyfinApp({} as Config, {} as Database, {}),
    ).resolves.toBeNull()
  })

  it("fails closed when a listener is explicitly configured without Jellyfin grants", async () => {
    await expect(
      buildPrivateJellyfinApp(
        { jellyfin: undefined } as Config,
        {} as Database,
        {
          STREAMSPACE_PRIVATE_INGRESS_HOST: "127.0.0.1",
          STREAMSPACE_PRIVATE_INGRESS_PORT: "3101",
        },
      ),
    ).rejects.toThrow("requires a valid server-side Jellyfin configuration")
  })

  it("rejects an ephemeral production listener port", async () => {
    await expect(
      buildPrivateJellyfinApp(
        {} as Config,
        {} as Database,
        {
          STREAMSPACE_PRIVATE_INGRESS_HOST: "127.0.0.1",
          STREAMSPACE_PRIVATE_INGRESS_PORT: "0",
        },
      ),
    ).rejects.toThrow("fixed non-zero port")
  })
})
