import { describe, expect, it, vi } from "vitest"
import { JellyfinLibraryAdapter } from "./library.js"

describe("Jellyfin library adapter", () => {
  it("uses a profile-scoped token in the header and returns safe catalog metadata", async () => {
    const requests: Array<{ url: URL; init?: RequestInit }> = []
    const tokenByProfile = new Map([
      ["profile-a", { userId: "jf-user-a", accessToken: "fixture-token-a" }],
      ["profile-b", { userId: "jf-user-b", accessToken: "fixture-token-b" }],
    ])
    const fetchImpl = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input))
      requests.push({ url, init })
      return new Response(
        JSON.stringify({
          Items: [
            {
              Id: "fixture-movie-1080p",
              Type: "Movie",
              Name: "Authorized H.264 Fixture",
              Overview: "Synthetic test title",
              ProductionYear: 2026,
              RunTimeTicks: 5_400_000_000,
            },
            { Id: "fixture-series", Type: "Series", Name: "Not a movie" },
            { Type: "Movie", Name: "Missing identity" },
          ],
        }),
        { status: 200 },
      )
    })
    const adapter = new JellyfinLibraryAdapter(
      "http://127.0.0.1:8096/",
      "fixture-library-one",
      async (profileId) => tokenByProfile.get(profileId) ?? null,
      fetchImpl,
    )

    const first = await adapter.listMovies("profile-a")
    const second = await adapter.listMovies("profile-b")

    expect(first).toEqual([
      {
        id: "jellyfin:fixture-movie-1080p",
        type: "movie",
        name: "Authorized H.264 Fixture",
        description: "Synthetic test title",
        releaseInfo: "2026",
        runtime: "9 min",
      },
    ])
    expect(second).toEqual(first)
    expect(requests.map(({ url }) => url.pathname)).toEqual([
      "/Users/jf-user-a/Items",
      "/Users/jf-user-b/Items",
    ])
    expect(requests.map(({ init }) => new Headers(init?.headers).get("authorization"))).toEqual([
      'MediaBrowser Token="fixture-token-a"',
      'MediaBrowser Token="fixture-token-b"',
    ])
    for (const { url } of requests) {
      expect(url.href).not.toContain("fixture-token")
      expect(url.searchParams.get("api_key")).toBeNull()
      expect(url.searchParams.get("IncludeItemTypes")).toBe("Movie")
      expect(url.searchParams.get("ParentId")).toBe("fixture-library-one")
      expect(url.searchParams.get("Recursive")).toBe("true")
    }
  })

  it("does not call Jellyfin if a profile has no delegated grant", async () => {
    const fetchImpl = vi.fn()
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "fixture-library-one",
      async () => null,
      fetchImpl,
    )
    await expect(adapter.listMovies("profile-unlinked")).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("continues through pages for the configured library", async () => {
    const requests: URL[] = []
    const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input))
      requests.push(url)
      const item = {
        Id: `fixture-${url.searchParams.get("StartIndex")}`,
        Name: `Fixture ${url.searchParams.get("StartIndex")}`,
        Type: "Movie",
      }
      return new Response(JSON.stringify({ Items: [item], TotalRecordCount: 2 }), { status: 200 })
    })
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "authorized-test-library",
      async () => ({ userId: "fixture-user", accessToken: "fixture-token" }),
      fetchImpl,
    )

    const items = await adapter.listMovies("profile-a")

    if (items === null) throw new Error("The linked profile should receive its library items")
    expect(items.map((item) => item.id)).toEqual(["jellyfin:fixture-0", "jellyfin:fixture-1"])
    expect(requests.map((url) => url.searchParams.get("StartIndex"))).toEqual(["0", "1"])
    expect(
      requests.every((url) => url.searchParams.get("ParentId") === "authorized-test-library"),
    ).toBe(true)
  })

  it("rejects an insecure non-loopback server URL", () => {
    expect(
      () =>
        new JellyfinLibraryAdapter(
          "http://media.example.test",
          "fixture-library-one",
          async () => null,
        ),
    ).toThrow("Jellyfin URL must use HTTP or HTTPS (non-loopback HTTP is disallowed; use HTTPS)")
  })
})
