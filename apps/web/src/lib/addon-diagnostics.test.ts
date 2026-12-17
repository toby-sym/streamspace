import { describe, expect, it } from "vitest"
import { addonManifestFailureMessage, sourceProviderFailureMessage } from "./addon-diagnostics"

describe("add-on diagnostics", () => {
  it("explains browser network failures without echoing provider URLs", () => {
    const message = addonManifestFailureMessage(
      new TypeError("Failed to fetch https://addon.example/manifest.json"),
    )

    expect(message).toContain("HTTPS")
    expect(message).toContain("CORS")
    expect(message).not.toContain("addon.example")
  })

  it("preserves an HTTP status while keeping provider details private", () => {
    expect(addonManifestFailureMessage(new Error("add-on returned HTTP 404"))).toContain("HTTP 404")
  })

  it("keeps other source results visible when a provider fails", () => {
    expect(sourceProviderFailureMessage(2)).toContain("2 add-ons could not")
    expect(sourceProviderFailureMessage(1)).toContain("Results from other add-ons remain available")
    expect(sourceProviderFailureMessage(0)).toBe("")
  })
})
