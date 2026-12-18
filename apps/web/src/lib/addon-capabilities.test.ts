import { describe, expect, it } from "vitest"
import type { InstalledAddon } from "./api"
import { declaredAddonCapabilities } from "./addon-capabilities"

function addon(
  resources: InstalledAddon["manifest"]["resources"],
  catalogs: InstalledAddon["manifest"]["catalogs"],
): InstalledAddon {
  return {
    id: "fixture-addon",
    manifestId: "fixture-addon",
    manifestUrl: "https://fixture.invalid/manifest.json",
    position: 0,
    enabled: false,
    manifest: {
      id: "fixture-addon",
      version: "1",
      name: "Fixture Add-on",
      resources,
      types: ["movie", "series"],
      catalogs,
    },
  }
}

describe("declared add-on capabilities", () => {
  it("uses catalog, search and stream declarations even for a disabled add-on", () => {
    const fixture = addon(
      ["catalog", { name: "stream", types: ["movie"] }],
      [
        { id: "popular", type: "movie", name: "Popular" },
        {
          id: "search",
          type: "movie",
          name: "Search",
          extra: [{ name: "search", isRequired: true }],
        },
      ],
    )

    expect(declaredAddonCapabilities(fixture)).toEqual([
      { id: "catalogs", label: "2 catalogs" },
      { id: "search", label: "Search" },
      { id: "playback", label: "Playback · Movies" },
    ])
  })

  it("does not claim search if another required catalog parameter is missing", () => {
    const fixture = addon(["catalog", "stream"], [
      {
        id: "search",
        type: "movie",
        extra: [
          { name: "search", isRequired: true },
          { name: "genre", isRequired: true },
        ],
      },
    ])

    expect(declaredAddonCapabilities(fixture)).toEqual([
      { id: "catalogs", label: "1 catalog" },
      { id: "playback", label: "Playback sources" },
    ])
  })

  it("labels known metadata and subtitle resources separately from playback", () => {
    const fixture = addon(["meta", "subtitles"], [])

    expect(declaredAddonCapabilities(fixture)).toEqual([
      { id: "metadata", label: "Metadata" },
      { id: "subtitles", label: "Subtitles" },
    ])
  })

  it("signals other resource declarations without claiming a known capability", () => {
    const fixture = addon(["custom-resource"], [])

    expect(declaredAddonCapabilities(fixture)).toEqual([
      { id: "other", label: "Other resources" },
    ])
  })
})
