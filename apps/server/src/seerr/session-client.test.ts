import { describe, expect, it, vi } from "vitest"
import { SeerrSessionReadClient } from "./session-client.js"

const cookie = "connect.sid=fixture-private-session-cookie"
const userId = "seerr-user-private-a"

describe("Seerr per-profile session read client", () => {
  it("encodes spaces in title queries the way Seerr's raw query validator accepts", async () => {
    const calls: URL[] = []
    const client = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      async (input) => {
        const url = new URL(String(input))
        calls.push(url)
        if (url.pathname.endsWith("/auth/me")) {
          return new Response(JSON.stringify({ id: userId, permissions: 32 }))
        }
        if (url.pathname.endsWith("/search")) {
          return new Response(JSON.stringify({ totalResults: 1, results: [{
            id: 731577,
            mediaType: "movie",
            title: "Streamspace Disposable Fixture",
          }] }))
        }
        return new Response(JSON.stringify({ pageInfo: { pages: 1 }, results: [] }))
      },
    )

    await expect(client.searchForProfile("profile-a", "Streamspace Disposable Fixture")).resolves.toMatchObject({
      state: "ready",
      items: [{ id: 731577, title: "Streamspace Disposable Fixture" }],
    })
    const search = calls.find((url) => url.pathname.endsWith("/search"))
    expect(search?.search).toBe("?query=Streamspace%20Disposable%20Fixture&page=1")
    expect(search?.search).not.toContain("+")
  })

  it("checks the mapped session and returns only allowlisted own-request fields", async () => {
    const calls: Array<{ url: URL; init?: RequestInit }> = []
    const client = new SeerrSessionReadClient(
      "https://seerr.example.test/base/",
      async (profileId) => profileId === "profile-a" ? { userId, sessionCookie: cookie } : null,
      async (input, init) => {
        const url = new URL(String(input))
        calls.push({ url, init })
        if (url.pathname.endsWith("/auth/me")) {
          return new Response(JSON.stringify({
            id: userId,
            email: "private@example.test",
            permissions: 32,
          }))
        }
        return new Response(JSON.stringify({
          pageInfo: { pages: 1 },
          results: [{
            id: 991,
            status: 2,
            type: "movie",
            media: {
              title: "Synthetic queued title",
              mediaType: "movie",
              tmdbId: 77,
              url: "https://private.example.test/item",
            },
            requestedBy: { id: userId, email: "private@example.test" },
          }],
        }))
      },
    )

    const result = await client.listOwnRequests("profile-a")

    expect(result).toEqual({
      state: "ready-for-read",
      hasMore: false,
      requests: [{
        type: "movie",
        title: "Synthetic queued title",
        availability: "unknown",
        requestStatus: "approved",
      }],
    })
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/base/api/v1/auth/me",
      "/base/api/v1/request",
    ])
    expect(calls[1]?.url.searchParams.get("userId")).toBeNull()
    expect(calls.every(({ init }) => new Headers(init?.headers).get("cookie") === cookie)).toBe(true)
    expect(calls.every(({ init }) => init?.redirect === "error")).toBe(true)
    expect(JSON.stringify(result)).not.toMatch(/connect\.sid|fixture-private-session-cookie|seerr-user-private-a|private@example|tmdbId|private\.example/i)
  })

  it("matches Seerr's numeric upstream user IDs to the server-side string mapping", async () => {
    const client = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => ({ userId: "42", sessionCookie: cookie }),
      async (input) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith("/auth/me")) {
          return new Response(JSON.stringify({ id: 42, permissions: 32 }))
        }
        return new Response(JSON.stringify({ pageInfo: { pages: 1 }, results: [] }))
      },
    )

    await expect(client.listOwnRequests("profile-a")).resolves.toEqual({
      state: "ready-for-read",
      hasMore: false,
      requests: [],
    })
  })

  it("resolves a missing request title through the same mapped user session and keeps provider IDs private", async () => {
    const calls: Array<{ path: string; cookie: string | null }> = []
    const client = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      async (input, init) => {
        const url = new URL(String(input))
        calls.push({ path: url.pathname, cookie: new Headers(init?.headers).get("cookie") })
        if (url.pathname.endsWith("/auth/me")) return new Response(JSON.stringify({ id: userId, permissions: 32 }))
        if (url.pathname.endsWith("/api/v1/request")) {
          return new Response(JSON.stringify({
            pageInfo: { pages: 1 },
            results: [{
              status: 1,
              type: "movie",
              media: { tmdbId: 731577, mediaType: "movie", status: 2 },
              requestedBy: { id: userId },
            }],
          }))
        }
        return new Response(JSON.stringify({ id: 731577, title: "Synthetic title resolved privately" }))
      },
    )

    const result = await client.listOwnRequests("profile-a")
    expect(result).toEqual({
      state: "ready-for-read",
      hasMore: false,
      requests: [{
        type: "movie",
        title: "Synthetic title resolved privately",
        availability: "pending",
        requestStatus: "pending-approval",
      }],
    })
    expect(calls.map(({ path }) => path)).toEqual([
      "/api/v1/auth/me",
      "/api/v1/request",
      "/api/v1/movie/731577",
    ])
    expect(calls.every(({ cookie: sentCookie }) => sentCookie === cookie)).toBe(true)
    expect(JSON.stringify(result)).not.toMatch(/tmdbId|731577|connect\.sid|fixture-private-session-cookie|seerr-user-private-a/i)
  })

  it("returns safe unlinked, expired, and mismatched states without listing another user's requests", async () => {
    const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/auth/me")) {
        return new Response(JSON.stringify({ id: "some-other-user" }))
      }
      return new Response(JSON.stringify({ results: [] }))
    })
    const noGrant = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => null,
      fetchImpl,
    )
    await expect(noGrant.listOwnRequests("unlinked")).resolves.toEqual({
      state: "profile-unlinked",
      requests: [],
    })
    expect(fetchImpl).not.toHaveBeenCalled()

    const mismatch = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      fetchImpl,
    )
    await expect(mismatch.listOwnRequests("profile-a")).resolves.toEqual({
      state: "profile-session-mismatch",
      requests: [],
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    const expired = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      async () => new Response("{}", { status: 401 }),
    )
    await expect(expired.listOwnRequests("profile-a")).resolves.toEqual({
      state: "session-expired",
      requests: [],
    })
  })

  it("distinguishes a linked user without request permission from a read-ready user", async () => {
    const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/auth/me")) {
        return new Response(JSON.stringify({ id: userId, permissions: 0 }))
      }
      return new Response(JSON.stringify({ results: [] }))
    })
    const resolver = Object.assign(async () => ({ userId, sessionCookie: cookie }), {
      unlinkProfile: vi.fn(async () => {}),
    })
    const client = new SeerrSessionReadClient("https://seerr.example.test", resolver, fetchImpl)

    await expect(client.getReadiness("profile-a")).resolves.toEqual({
      state: "no-request-permission",
      canUnlink: true,
    })
    await expect(client.listOwnRequests("profile-a")).resolves.toEqual({
      state: "no-request-permission",
      requests: [],
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(
      [...fetchImpl.mock.calls].every(([input]) => new URL(String(input)).pathname.endsWith("/auth/me")),
    ).toBe(true)

    expect(await client.unlinkProfile("profile-a")).toBe(true)
    expect(resolver.unlinkProfile).toHaveBeenCalledExactlyOnceWith("profile-a")
  })

  it("does not use an administrator session to read another profile's requests", async () => {
    const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/auth/me")) {
        return new Response(JSON.stringify({ id: userId, permissions: 34 }))
      }
      return new Response(JSON.stringify({ results: [{ media: { title: "Other profile request" } }] }))
    })
    const client = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      fetchImpl,
    )

    await expect(client.getReadiness("profile-a")).resolves.toEqual({
      state: "no-request-permission",
      canUnlink: false,
    })
    await expect(client.listOwnRequests("profile-a")).resolves.toEqual({
      state: "no-request-permission",
      requests: [],
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(
      [...fetchImpl.mock.calls].every(([input]) => new URL(String(input)).pathname.endsWith("/auth/me")),
    ).toBe(true)
  })

  it("normalizes upstream and resolver errors without exposing session material", async () => {
    const fetchImpl = vi.fn(async () => { throw new Error(`failed ${cookie} ${userId}`) })
    const client = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      fetchImpl,
    )
    await expect(client.listOwnRequests("profile-a")).rejects.toThrow("Seerr session request failed")
    await expect(client.listOwnRequests("profile-a")).rejects.not.toThrow(cookie)

    const badResolver = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => { throw new Error(cookie) },
      fetchImpl,
    )
    await expect(badResolver.listOwnRequests("profile-a")).rejects.toThrow("Seerr session lookup failed")
  })

  it("rejects an unsafe injected cookie before contacting Seerr", async () => {
    const fetchImpl = vi.fn()
    const client = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: "connect.sid=bad\r\nX-Api-Key=leak" }),
      fetchImpl,
    )
    await expect(client.listOwnRequests("profile-a")).resolves.toEqual({
      state: "session-unavailable",
      requests: [],
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
