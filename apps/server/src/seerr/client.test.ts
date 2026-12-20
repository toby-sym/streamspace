import { describe, expect, it, vi } from "vitest"
import { SeerrClient } from "./client.js"

describe("Seerr profile search client", () => {
  it("returns allowlisted search and request status for each mapped profile", async () => {
    const requests: Array<{ url: URL; init?: RequestInit }> = []
    const userByProfile = new Map([
      ["profile-a", "seerr-user-a"],
      ["profile-b", "seerr-user-b"],
    ])
    const fetchImpl = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input))
      requests.push({ url, init })
      if (url.pathname.endsWith("/search")) {
        return new Response(
          JSON.stringify({
            totalResults: 21,
            results: [
              {
                id: 123,
                mediaType: "movie",
                title: "Fixture Movie",
                overview: "Synthetic result",
                mediaInfo: { status: 5 },
                requests: [{ status: 3, requestedBy: { id: 999, email: "someone-else" } }],
                posterPath: "https://external.example/poster.jpg",
              },
              { id: 456, mediaType: "tv", name: "Fixture Series", mediaInfo: { status: 3 } },
              { id: "not-an-integer", mediaType: "movie", title: "Invalid result" },
              { id: 789, mediaType: "person", name: "Not a title" },
            ],
          }),
          { status: 200 },
        )
      }
      const userId = url.pathname.split("/")[5]
      return new Response(
        JSON.stringify({
          pageInfo: { pages: 1 },
          results: [
            {
              status: userId === "seerr-user-a" ? 1 : 2,
              type: "movie",
              media: { tmdbId: 123, mediaType: "movie", status: 5 },
              requestedBy: { id: userId, email: `${userId}@private.example` },
            },
          ],
        }),
        { status: 200 },
      )
    })
    const client = new SeerrClient(
      "https://seerr.example.test/base/",
      "server-only-fixture-key",
      async (profileId) => userByProfile.get(profileId) ?? null,
      fetchImpl,
    )

    const first = await client.searchForProfile("profile-a", " fixture ")
    const second = await client.searchForProfile("profile-b", "fixture")

    expect(first).toEqual({
      state: "ready",
      hasMore: true,
      items: [
        {
          id: 123,
          type: "movie",
          title: "Fixture Movie",
          overview: "Synthetic result",
          availability: "available",
          requestStatus: "pending-approval",
        },
        {
          id: 456,
          type: "series",
          title: "Fixture Series",
          availability: "processing",
          requestStatus: "not-requested",
        },
      ],
    })
    expect(second?.items[0]?.requestStatus).toBe("approved")
    expect(JSON.stringify([first, second])).not.toMatch(/private\.example|poster\.jpg|someone-else|server-only-fixture-key/i)
    expect(requests.map(({ url }) => url.pathname)).toEqual([
      "/base/api/v1/search",
      "/base/api/v1/user/seerr-user-a/requests",
      "/base/api/v1/search",
      "/base/api/v1/user/seerr-user-b/requests",
    ])
    expect(requests[0]?.url.searchParams.get("query")).toBe("fixture")
    expect(requests[0]?.url.searchParams.get("userId")).toBeNull()
    expect(requests.map(({ init }) => new Headers(init?.headers).get("X-Api-Key"))).toEqual([
      "server-only-fixture-key",
      "server-only-fixture-key",
      "server-only-fixture-key",
      "server-only-fixture-key",
    ])
    expect(requests.every(({ url }) => !url.href.includes("server-only-fixture-key"))).toBe(true)
  })

  it("does not contact Seerr without a profile mapping and bounds the query", async () => {
    const fetchImpl = vi.fn()
    const client = new SeerrClient(
      "https://seerr.example.test",
      "fixture-key",
      async () => null,
      fetchImpl,
    )
    await expect(client.searchForProfile("profile-unlinked", "fixture")).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
    await expect(client.searchForProfile("profile-unlinked", " ")).rejects.toThrow(
      "Seerr search query must be between 1 and 100 characters",
    )
  })

  it("caps the returned title list and trims oversized display text", async () => {
    const client = new SeerrClient(
      "https://seerr.example.test",
      "fixture-key",
      async () => "fixture-user",
      async (input) => {
        const url = new URL(String(input))
        return new Response(
          JSON.stringify(
            url.pathname.endsWith("/search")
              ? {
                  totalResults: 30,
                  results: Array.from({ length: 30 }, (_, index) => ({
                    id: index + 1,
                    mediaType: "movie",
                    title: `Title ${index + 1}`,
                    overview: "x".repeat(700),
                  })),
                }
              : { pageInfo: { pages: 1 }, results: [] },
          ),
          { status: 200 },
        )
      },
    )

    const result = await client.searchForProfile("profile-a", "fixture")

    expect(result?.items).toHaveLength(20)
    expect(result?.hasMore).toBe(true)
    expect(result?.items[0]?.overview).toHaveLength(500)
  })

  it("rejects unsafe server URLs and missing API keys", () => {
    expect(
      () => new SeerrClient("https://user:pass@seerr.example.test", "key", async () => "user"),
    ).toThrow("Seerr URL must not contain URL credentials")
    expect(
      () => new SeerrClient("https://seerr.example.test", " ", async () => "user"),
    ).toThrow("Seerr API key is required")
  })
})
