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

  it("rechecks the profile grant and stops upstream requests after revocation", async () => {
    let revoked = false
    let upstreamCalls = 0
    const fetchImpl = vi.fn(async () => {
      upstreamCalls += 1
      return new Response(
        JSON.stringify({
          Items: [{ Id: "fixture-movie", Name: "Fixture Movie", Type: "Movie" }],
        }),
        { status: 200 },
      )
    })
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "configured-library",
      async () => revoked ? null : { userId: "fixture-user", accessToken: "fixture-token" },
      fetchImpl,
    )

    const beforeRevocation = await adapter.listMovies("profile-a")
    expect(beforeRevocation?.map((item) => item.id)).toEqual(["jellyfin:fixture-movie"])
    expect(upstreamCalls).toBe(1)

    revoked = true
    await expect(adapter.listMovies("profile-a")).resolves.toBeNull()
    await expect(adapter.playbackCapability("profile-a", "jellyfin:fixture-movie")).resolves.toBeNull()
    expect(upstreamCalls).toBe(1)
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

  it("negotiates capability only for items in the configured library and keeps each profile grant server-side", async () => {
    const requests: Array<{ url: URL; init?: RequestInit }> = []
    const grants = new Map([
      ["profile-a", { userId: "jf-user-a", accessToken: "fixture-token-a" }],
      ["profile-b", { userId: "jf-user-b", accessToken: "fixture-token-b" }],
    ])
    const fetchImpl = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input))
      requests.push({ url, init })
      if (url.pathname.endsWith("/Items")) {
        return new Response(
          JSON.stringify({
            Items: [{ Id: "fixture-movie", Name: "Fixture Movie", Type: "Movie" }],
          }),
          { status: 200 },
        )
      }
      const userId = url.searchParams.get("UserId")
      return new Response(
        JSON.stringify({
          MediaSources: [
            {
              SupportsDirectPlay: userId === "jf-user-a",
              SupportsDirectStream: false,
              SupportsTranscoding: userId === "jf-user-b",
              Path: "/private/media/fixture.mkv",
              TranscodingUrl: "https://jellyfin.example.test/stream?api_key=private",
              RequiredHttpHeaders: { Authorization: "private-header" },
            },
          ],
        }),
        { status: 200 },
      )
    })
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "configured-library",
      async (profileId) => grants.get(profileId) ?? null,
      fetchImpl,
    )

    const first = await adapter.playbackCapability("profile-a", "jellyfin:fixture-movie")
    const second = await adapter.playbackCapability("profile-b", "jellyfin:fixture-movie")

    expect(first).toEqual({ state: "direct-play" })
    expect(second).toEqual({ state: "transcode-needed" })
    expect(requests).toHaveLength(4)
    for (const { url, init } of requests) {
      if (!init) throw new Error("Jellyfin request options should be present")
      expect(url.searchParams.get("api_key")).toBeNull()
      expect(url.href).not.toContain("fixture-token")
      expect(new Headers(init?.headers).get("authorization")).toContain("fixture-token-")
      if (init?.method !== "POST") {
        expect(url.searchParams.get("ParentId")).toBe("configured-library")
        expect(url.searchParams.get("Ids")).toBeNull()
        expect(url.searchParams.get("Recursive")).toBe("true")
      } else {
        expect(url.pathname).toBe("/Items/fixture-movie/PlaybackInfo")
        expect(JSON.parse(String(init.body))).toEqual({
          UserId: url.searchParams.get("UserId"),
          EnableDirectPlay: true,
          EnableDirectStream: true,
          EnableTranscoding: true,
          AutoOpenLiveStream: false,
        })
      }
    }
    expect(JSON.stringify([first, second])).not.toMatch(/private|fixture\.mkv|api_key|Authorization/i)
  })

  it("does not request playback info for an item outside the configured library", async () => {
    const requests: URL[] = []
    const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
      requests.push(new URL(String(input)))
      return new Response(JSON.stringify({ Items: [] }), { status: 200 })
    })
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "configured-library",
      async () => ({ userId: "fixture-user", accessToken: "fixture-token" }),
      fetchImpl,
    )

    await expect(adapter.playbackCapability("profile-a", "jellyfin:outside-library")).resolves.toEqual({
      state: "not-found",
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.pathname).toBe("/Users/fixture-user/Items")
    expect(requests[0]?.searchParams.get("ParentId")).toBe("configured-library")
  })

  it("treats Jellyfin 404 on a configured-library listing as not found", async () => {
    const requests: URL[] = []
    const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
      requests.push(new URL(String(input)))
      return new Response("", { status: 404 })
    })
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "configured-library",
      async () => ({ userId: "fixture-user", accessToken: "fixture-token" }),
      fetchImpl,
    )

    await expect(adapter.playbackCapability("profile-a", "jellyfin:outside-library")).resolves.toEqual({
      state: "not-found",
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.pathname).toBe("/Users/fixture-user/Items")
  })

  it("reports unsupported when Jellyfin offers no direct or transcoded source", async () => {
    const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input))
      return new Response(
        JSON.stringify(
            url.pathname.endsWith("/Items")
              ? { Items: [{ Id: "fixture-movie", Name: "Fixture Movie", Type: "Movie" }] }
            : { MediaSources: [{ SupportsDirectPlay: false, SupportsDirectStream: false, SupportsTranscoding: false }] },
        ),
        { status: 200 },
      )
    })
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "configured-library",
      async () => ({ userId: "fixture-user", accessToken: "fixture-token" }),
      fetchImpl,
    )

    await expect(adapter.playbackCapability("profile-a", "jellyfin:fixture-movie")).resolves.toEqual({
      state: "unsupported",
    })
  })


  it("allows the private Compose service only with its explicit opt-in", () => {
    expect(() => new JellyfinLibraryAdapter(
      "http://jellyfin:8096",
      "fixture-library-one",
      async () => null,
    )).toThrow("Jellyfin URL must use HTTP or HTTPS")
    expect(() => new JellyfinLibraryAdapter(
      "http://jellyfin:8096",
      "fixture-library-one",
      async () => null,
      fetch,
      true,
    )).not.toThrow()
    expect(() => new JellyfinLibraryAdapter(
      "http://jellyfin:8096/private",
      "fixture-library-one",
      async () => null,
      fetch,
      true,
    )).toThrow("Jellyfin URL must not contain credentials, a path, or query data")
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
