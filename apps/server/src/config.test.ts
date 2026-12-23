import { describe, expect, it } from "vitest"
import { loadConfig } from "./config.js"

const valid = {
  DATABASE_URL: "postgresql://localhost/conduit",
  BETTER_AUTH_SECRET: "a-secure-development-secret",
  BETTER_AUTH_URL: "http://localhost:3000",
  ADDON_ENCRYPTION_KEY: "11".repeat(32),
}

describe("configuration", () => {
  it("accepts a hexadecimal encryption key", () => {
    expect(loadConfig(valid).addonEncryptionKey).toHaveLength(32)
  })

  it("requires database configuration", () => {
    expect(() => loadConfig({ ...valid, DATABASE_URL: "" })).toThrow("DATABASE_URL is required")
  })

  it("defaults to the compatible first-user bootstrap mode", () => {
    expect(loadConfig(valid).bootstrapMode).toBe("first-user")
  })

  it("requires a token for setup-token mode", () => {
    expect(() => loadConfig({ ...valid, CONDUIT_BOOTSTRAP_MODE: "setup-token" })).toThrow(
      "CONDUIT_BOOTSTRAP_TOKEN is required",
    )
    expect(
      loadConfig({
        ...valid,
        CONDUIT_BOOTSTRAP_MODE: "setup-token",
        CONDUIT_BOOTSTRAP_TOKEN: "private-token",
      }).bootstrapToken,
    ).toBe("private-token")
  })

  it("rejects unknown bootstrap modes", () => {
    expect(() => loadConfig({ ...valid, CONDUIT_BOOTSTRAP_MODE: "unsafe" })).toThrow(
      "CONDUIT_BOOTSTRAP_MODE must be setup-token, first-user, or manual",
    )
  })


  it("keeps Jellyfin disabled for partial optional settings without stopping Streamspace startup", () => {
    expect(loadConfig(valid).jellyfin).toBeUndefined()
    const partial = loadConfig({
      ...valid,
      STREAMSPACE_JELLYFIN_URL: "https://jellyfin.example.test",
    })
    expect(partial.jellyfin).toBeUndefined()
    expect(partial.jellyfinSetupIssue).toBe("incomplete")
    expect(partial.bootstrapMode).toBe("first-user")
    expect(partial.authUrl).toBe("http://localhost:3000")
  })

  it("disables invalid optional Jellyfin settings with a safe category and no raw value", () => {
    const malformedJson = loadConfig({
      ...valid,
      STREAMSPACE_JELLYFIN_URL: "https://jellyfin.example.test",
      STREAMSPACE_JELLYFIN_LIBRARY_ID: "fixture-library",
      STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON: "{not-json",
    })
    expect(malformedJson.jellyfin).toBeUndefined()
    expect(malformedJson.jellyfinSetupIssue).toBe("invalid")

    const malformedBoolean = loadConfig({
      ...valid,
      STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP: "tru",
    })
    expect(malformedBoolean.jellyfin).toBeUndefined()
    expect(malformedBoolean.jellyfinSetupIssue).toBe("invalid")
    expect(JSON.stringify(malformedBoolean)).not.toContain("{not-json")
  })

  it("validates distinct server-side profile grants without exposing them through config summaries", () => {
    const profileId = "00000000-0000-4000-8000-000000000001"
    const configured = loadConfig({
      ...valid,
      STREAMSPACE_JELLYFIN_URL: "https://jellyfin.example.test",
      STREAMSPACE_JELLYFIN_LIBRARY_ID: "authorized-library",
      STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON: JSON.stringify({
        [profileId]: { userId: "jf-user-one", accessToken: "synthetic-token-value-12345" },
      }),
    })
    expect(configured.jellyfin?.profileGrants[profileId]?.userId).toBe("jf-user-one")
    expect(configured.jellyfin?.url).toBe("https://jellyfin.example.test")
    const duplicateUserMapping = loadConfig({
      ...valid,
      STREAMSPACE_JELLYFIN_URL: "https://jellyfin.example.test",
      STREAMSPACE_JELLYFIN_LIBRARY_ID: "authorized-library",
      STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON: JSON.stringify({
        [profileId]: { userId: "jf-user-one", accessToken: "synthetic-token-value-12345" },
        "00000000-0000-4000-8000-000000000002": { userId: "jf-user-one", accessToken: "synthetic-token-value-67890" },
      }),
    })
    expect(duplicateUserMapping.jellyfin).toBeUndefined()
    expect(duplicateUserMapping.jellyfinSetupIssue).toBe("invalid")
    expect(duplicateUserMapping.bootstrapMode).toBe("first-user")
  })

  it("allows only the named private Compose HTTP service when separately opted in", () => {
    const validPrivate = {
      ...valid,
      STREAMSPACE_JELLYFIN_URL: "http://jellyfin:8096",
      STREAMSPACE_JELLYFIN_LIBRARY_ID: "authorized-library",
      STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON: JSON.stringify({
        "00000000-0000-4000-8000-000000000001": { userId: "jf-user-one", accessToken: "synthetic-token-value-12345" },
      }),
      STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP: "true",
    }
    expect(loadConfig(validPrivate).jellyfin?.allowPrivateComposeHttp).toBe(true)
    const rejectedPublicHttp = loadConfig({
      ...validPrivate,
      STREAMSPACE_JELLYFIN_URL: "http://example.test:8096",
    })
    expect(rejectedPublicHttp.jellyfin).toBeUndefined()
    expect(rejectedPublicHttp.jellyfinSetupIssue).toBe("invalid")
  })

  it("keeps Seerr profile requests disabled by default and validates the private service opt-in", () => {
    expect(loadConfig(valid).seerr).toBeUndefined()
    expect(loadConfig(valid).seerrSetupIssue).toBeUndefined()
    const partial = loadConfig({ ...valid, STREAMSPACE_SEERR_REQUESTS_ENABLED: "true" })
    expect(partial.seerr).toBeUndefined()
    expect(partial.seerrSetupIssue).toBe("incomplete")

    const enabled = loadConfig({
      ...valid,
      STREAMSPACE_SEERR_URL: "http://seerr:5055",
      STREAMSPACE_SEERR_REQUESTS_ENABLED: "true",
      STREAMSPACE_SEERR_ALLOW_PRIVATE_COMPOSE_HTTP: "true",
    })
    expect(enabled.seerr).toEqual({ url: "http://seerr:5055", allowPrivateComposeHttp: true })

    const rejectedPublicHttp = loadConfig({
      ...valid,
      STREAMSPACE_SEERR_URL: "http://seerr.example.test:5055",
      STREAMSPACE_SEERR_REQUESTS_ENABLED: "true",
      STREAMSPACE_SEERR_ALLOW_PRIVATE_COMPOSE_HTTP: "true",
    })
    expect(rejectedPublicHttp.seerr).toBeUndefined()
    expect(rejectedPublicHttp.seerrSetupIssue).toBe("invalid")

    const invalidBoolean = loadConfig({ ...valid, STREAMSPACE_SEERR_REQUESTS_ENABLED: "yes" })
    expect(invalidBoolean.seerr).toBeUndefined()
    expect(invalidBoolean.seerrSetupIssue).toBe("invalid")
  })

  it("rejects public HTTP origins in production", () => {
    expect(() =>
      loadConfig({
        ...valid,
        NODE_ENV: "production",
        BETTER_AUTH_URL: "http://example.com",
      }),
    ).toThrow("BETTER_AUTH_URL must use HTTPS in production")
  })

  it("allows loopback HTTP for local production containers", () => {
    expect(
      loadConfig({ ...valid, NODE_ENV: "production", WEB_ORIGIN: "http://localhost:8321" }).webOrigin,
    ).toBe("http://localhost:8321")
  })
})
