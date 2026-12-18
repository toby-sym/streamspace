import { describe, expect, it } from "vitest"
import {
  addonChangeFailureMessage,
  addonManifestFailureMessage,
  catalogFailureMessage,
  sourceEmptyState,
  sourceProviderFailureMessage,
} from "./addon-diagnostics"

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

  it("keeps add-on management failures actionable without echoing manifest URLs", () => {
    const update = addonChangeFailureMessage(
      "update",
      new Error("Failed https://fixture.invalid/manifest.json?auth=private"),
    )
    const remove = addonChangeFailureMessage("uninstall", new Error("request failed HTTP 503"))

    expect(update).toContain("Check your connection and retry")
    expect(update).not.toContain("fixture.invalid")
    expect(update).not.toContain("private")
    expect(remove).toContain("HTTP 503")
    expect(remove).toContain("Try again")
  })

  it("keeps other source results visible when a provider fails", () => {
    expect(sourceProviderFailureMessage(2, 3)).toContain("2 add-ons could not")
    expect(sourceProviderFailureMessage(1, 2)).toContain(
      "Responses from reachable add-ons remain visible",
    )
    expect(sourceProviderFailureMessage(1, 1)).toContain(
      "None of the selected add-ons could be reached",
    )
    expect(sourceProviderFailureMessage(0)).toBe("")
  })

  it("distinguishes catalog unavailability from a successful empty catalog", () => {
    const message = catalogFailureMessage(
      new TypeError("Failed to fetch https://fixture.invalid/private/manifest.json?auth=secret"),
    )

    expect(message).toContain("could not be reached")
    expect(message).toContain("CORS")
    expect(message).not.toContain("fixture.invalid")
    expect(message).not.toContain("secret")
  })

  it("explains why no playback source is available", () => {
    expect(
      sourceEmptyState({
        eligibleAddons: 0,
        attemptedAddons: 0,
        failedAddons: 0,
        selectedAddon: false,
        lookupFailed: false,
      }).title,
    ).toBe("No compatible source add-ons")
    expect(
      sourceEmptyState({
        eligibleAddons: 1,
        attemptedAddons: 1,
        failedAddons: 0,
        selectedAddon: false,
        lookupFailed: false,
      }).description,
    ).toContain("Your add-ons responded")
    expect(
      sourceEmptyState({
        eligibleAddons: 1,
        attemptedAddons: 1,
        failedAddons: 1,
        selectedAddon: false,
        lookupFailed: false,
      }).title,
    ).toBe("Source add-ons unavailable")
    expect(
      sourceEmptyState({
        eligibleAddons: 2,
        attemptedAddons: 1,
        failedAddons: 0,
        selectedAddon: true,
        lookupFailed: false,
      }).description,
    ).toContain("Show all add-ons")
    expect(
      sourceEmptyState({
        eligibleAddons: 2,
        attemptedAddons: 2,
        failedAddons: 1,
        selectedAddon: false,
        lookupFailed: false,
      }).description,
    ).toContain("Reachable add-ons returned no source")
  })
})
