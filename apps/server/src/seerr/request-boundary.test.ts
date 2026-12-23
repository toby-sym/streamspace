import { describe, expect, it, vi } from "vitest"
import { SeerrSessionRequestBoundary } from "./request-boundary.js"

const cookie = "connect.sid=synthetic-private-session"
const userId = "seerr-user-41"
const input = { kind: "movie" as const, mediaId: 77 }

function response(status: number, body: unknown = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

describe("default-off Seerr profile request boundary", () => {
  it("stays disabled by default and does not resolve a profile or contact Seerr", async () => {
    const resolve = vi.fn(async () => ({ userId, sessionCookie: cookie }))
    const fetchImpl = vi.fn()
    const boundary = new SeerrSessionRequestBoundary("https://seerr.example.test", resolve, undefined, fetchImpl)

    await expect(boundary.submit("profile-a", input)).resolves.toEqual({ state: "disabled" })
    expect(resolve).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("posts one allowlisted movie request only after the mapped non-admin user has request permission", async () => {
    const calls: Array<{ url: URL; init?: RequestInit }> = []
    const boundary = new SeerrSessionRequestBoundary(
      "https://seerr.example.test/base",
      async () => ({ userId, sessionCookie: cookie }),
      true,
      async (resource, init) => {
        const url = new URL(String(resource))
        calls.push({ url, init })
        if (url.pathname.endsWith("/auth/me")) {
          return response(200, { id: userId, permissions: 32 })
        }
        return response(201, { id: 90 })
      },
    )

    await expect(boundary.submit("profile-a", input)).resolves.toEqual({ state: "submitted" })
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/base/api/v1/auth/me",
      "/base/api/v1/request",
    ])
    expect(calls[1]?.init?.method).toBe("POST")
    expect(calls[1]?.init?.body).toBe(JSON.stringify({ mediaType: "movie", mediaId: 77 }))
    expect(new Headers(calls[1]?.init?.headers).get("cookie")).toBe(cookie)
    expect(calls.every(({ init }) => init?.redirect === "error")).toBe(true)
    expect(calls[1]?.init?.body).not.toContain("userId")
    expect(calls[1]?.init?.body).not.toContain("ignoreQuota")
  })

  it("requires a type-appropriate permission for a series and passes only selected seasons", async () => {
    const calls: Array<{ url: URL; init?: RequestInit }> = []
    const boundary = new SeerrSessionRequestBoundary(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      true,
      async (resource, init) => {
        const url = new URL(String(resource))
        calls.push({ url, init })
        return url.pathname.endsWith("/auth/me")
          ? response(200, { id: userId, permissions: 524_288 })
          : response(201)
      },
    )

    await expect(boundary.submit("profile-a", { kind: "series", mediaId: 88, seasons: [1, 3] }))
      .resolves.toEqual({ state: "submitted" })
    expect(calls[1]?.init?.body).toBe(JSON.stringify({ mediaType: "tv", mediaId: 88, seasons: [1, 3] }))
  })

  it("does not treat a movie-only grant as permission to request TV seasons", async () => {
    const fetchImpl = vi.fn(async () => response(200, { id: userId, permissions: 262_144 }))
    const boundary = new SeerrSessionRequestBoundary(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      true,
      fetchImpl,
    )

    await expect(boundary.submit("profile-a", { kind: "series", mediaId: 88, seasons: [2] }))
      .resolves.toEqual({ state: "not-authorized" })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("denies unlinked, expired, mismatched, missing-permission, and admin identities before POST", async () => {
    const cases = [
      {
        label: "unlinked",
        grant: async () => null,
        fetchImpl: vi.fn(),
        state: "profile-unlinked",
      },
      {
        label: "expired",
        grant: async () => ({ userId, sessionCookie: cookie }),
        fetchImpl: vi.fn(async () => response(401)),
        state: "session-unavailable",
      },
      {
        label: "mismatched",
        grant: async () => ({ userId, sessionCookie: cookie }),
        fetchImpl: vi.fn(async () => response(200, { id: "other-user", permissions: 32 })),
        state: "profile-session-mismatch",
      },
      {
        label: "no movie permission",
        grant: async () => ({ userId, sessionCookie: cookie }),
        fetchImpl: vi.fn(async () => response(200, { id: userId, permissions: 524_288 })),
        state: "not-authorized",
      },
      {
        label: "admin fallback",
        grant: async () => ({ userId, sessionCookie: cookie }),
        fetchImpl: vi.fn(async () => response(200, { id: userId, permissions: 34 })),
        state: "not-authorized",
      },
    ] as const

    for (const entry of cases) {
      const boundary = new SeerrSessionRequestBoundary(
        "https://seerr.example.test",
        entry.grant,
        true,
        entry.fetchImpl,
      )
      await expect(boundary.submit("profile-a", input), entry.label).resolves.toEqual({ state: entry.state })
      expect(entry.fetchImpl.mock.calls.every(([url]) => !new URL(String(url)).pathname.endsWith("/request")), entry.label)
        .toBe(true)
    }
  })

  it("rejects unsafe request shape before identity lookup", async () => {
    const fetchImpl = vi.fn()
    const boundary = new SeerrSessionRequestBoundary(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      true,
      fetchImpl,
    )

    await expect(boundary.submit("profile-a", { kind: "series", mediaId: 88, seasons: [] }))
      .resolves.toEqual({ state: "not-authorized" })
    await expect(boundary.submit("profile-a", { kind: "series", mediaId: 88, seasons: [1, 1] }))
      .resolves.toEqual({ state: "not-authorized" })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("never retries an ambiguous submit and reports the outcome as unknown", async () => {
    const fetchImpl = vi.fn(async (resource: URL | RequestInfo) => {
      const url = new URL(String(resource))
      if (url.pathname.endsWith("/auth/me")) return response(200, { id: userId, permissions: 32 })
      throw new Error("synthetic transport reset")
    })
    const boundary = new SeerrSessionRequestBoundary(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      true,
      fetchImpl,
    )

    await expect(boundary.submit("profile-a", input)).resolves.toEqual({ state: "outcome-unknown" })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(new URL(String(fetchImpl.mock.calls[1]?.[0])).pathname).toBe("/api/v1/request")
  })

  it("preserves provider duplicate and quota/permission rejection without exposing details or retrying", async () => {
    for (const [status, expected] of [[409, "duplicate"], [403, "provider-rejected"], [202, "provider-rejected"]] as const) {
      const calls: Array<{ url: URL; init?: RequestInit }> = []
      const boundary = new SeerrSessionRequestBoundary(
        "https://seerr.example.test",
        async () => ({ userId, sessionCookie: cookie }),
        true,
        async (resource, init) => {
          const url = new URL(String(resource))
          calls.push({ url, init })
          return url.pathname.endsWith("/auth/me")
            ? response(200, { id: userId, permissions: 32 })
            : response(status, { message: "synthetic private provider detail" })
        },
      )

      await expect(boundary.submit("profile-a", input)).resolves.toEqual({ state: expected })
      expect(calls.filter(({ url }) => url.pathname.endsWith("/request"))).toHaveLength(1)
      expect(JSON.stringify(calls)).not.toContain("synthetic private provider detail")
    }
  })
})
