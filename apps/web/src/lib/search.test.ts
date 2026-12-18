import { describe, expect, it, vi } from "vitest"
import type { InstalledAddon } from "./api"
import { searchAddons, searchableCatalogs } from "./search"

function addon(
  id: string,
  options: { enabled?: boolean; searchable?: boolean; type?: string } = {},
): InstalledAddon {
  return {
    id,
    manifestId: `org.${id}`,
    manifestUrl: `https://${id}.example/manifest.json`,
    position: 0,
    enabled: options.enabled ?? true,
    manifest: {
      id: `org.${id}`,
      version: "1",
      name: id,
      resources: ["catalog"],
      types: [options.type ?? "movie"],
      catalogs: [
        {
          id: "search",
          type: options.type ?? "movie",
          extra: options.searchable === false ? [] : [{ name: "search", isRequired: true }],
        },
      ],
    },
  }
}

describe("global add-on search", () => {
  it("only discovers enabled catalogs with a search extra", () => {
    const requiresGenre = addon("requires-genre")
    requiresGenre.manifest.catalogs[0]?.extra?.push({ name: "genre", isRequired: true })
    expect(
      searchableCatalogs([
        addon("ready"),
        addon("disabled", { enabled: false }),
        addon("browse-only", { searchable: false }),
        requiresGenre,
      ]).map(({ addon: item }) => item.id),
    ).toEqual(["ready"])
  })

  it("queries concurrently, de-duplicates, attributes sources, and tolerates failures", async () => {
    const first = addon("first")
    first.manifest.catalogs[0]!.name = "Search index"
    const second = addon("second")
    second.manifest.catalogs[0]!.name = "More results"
    const load = vi.fn(async (url: string) => {
      if (url.includes("broken")) throw new Error("offline")
      return [
        { id: "tt0133093", type: "movie", name: "The Matrix" },
        ...(url.includes("second")
          ? [{ id: "tt0242653", type: "movie", name: "The Matrix Revolutions" }]
          : []),
      ]
    })

    const response = await searchAddons(
      [first, addon("broken"), second],
      "matrix",
      { load, timeoutMs: 50 },
    )

    expect(load).toHaveBeenCalledTimes(3)
    expect(load).toHaveBeenCalledWith(
      "https://first.example/manifest.json",
      "movie",
      "search",
      [{ name: "search", value: "matrix" }],
    )
    expect(response.failedSources).toBe(1)
    expect(response.results).toHaveLength(2)
    expect(response.results[0]?.sources.map((source) => source.addonId)).toEqual([
      "first",
      "second",
    ])
    expect(response.results[0]?.sources.map((source) => source.catalogName)).toEqual([
      "Search index",
      "More results",
    ])
  })

  it("returns reachable results with their catalog identity when another source times out", async () => {
    vi.useFakeTimers()
    const slow = addon("slow")
    slow.manifest.name = "Slow Add-on"
    slow.manifest.catalogs[0]!.name = "Slow picks"
    const ready = addon("ready")
    ready.manifest.name = "Ready Add-on"
    ready.manifest.catalogs[0]!.name = "Film finder"
    const item = { id: "fixture-film", type: "movie", name: "Fixture Film" }
    const load = vi.fn((url: string) =>
      url.includes("slow") ? new Promise<never>(() => {}) : Promise.resolve([item]),
    )

    try {
      const pending = searchAddons([slow, ready], "fixture", { load, timeoutMs: 100 })
      await vi.advanceTimersByTimeAsync(100)
      const response = await pending

      expect(response.failedSources).toBe(1)
      expect(response.totalSources).toBe(2)
      expect(response.results).toEqual([
        {
          ...item,
          sources: [
            {
              addonId: "ready",
              addonName: "Ready Add-on",
              catalogId: "search",
              catalogName: "Film finder",
              type: "movie",
            },
          ],
        },
      ])
    } finally {
      vi.useRealTimers()
    }
  })
})
