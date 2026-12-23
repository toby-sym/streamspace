import { describe, expect, it, vi } from "vitest"
import { SeerrSessionLinkClient } from "./session-link-client.js"

const profileId = "00000000-0000-4000-8000-000000000001"

describe("Seerr profile session linking", () => {
  it("verifies the returned non-admin session before encryptable persistence", async () => {
    const linkProfile = vi.fn(async () => undefined)
    const calls: Array<{ url: URL; init: RequestInit }> = []
    const fetchImpl = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input))
      calls.push({ url, init: init ?? {} })
      if (url.pathname.endsWith("/auth/local")) {
        return new Response("{}", { status: 200, headers: { "set-cookie": "connect.sid=synthetic-link-session; Path=/; HttpOnly; Max-Age=3600" } })
      }
      return new Response(JSON.stringify({ id: 91, permissions: 32 }), { status: 200 })
    })
    const now = new Date("2026-12-23T15:00:00.000Z")
    const linker = new SeerrSessionLinkClient(
      "https://seerr.example.test",
      { linkProfile },
      fetchImpl,
      () => now,
    )

    await expect(linker.linkProfile(profileId, "test@example.test", "synthetic-password")).resolves.toEqual({ state: "linked" })
    expect(calls.map(({ url }) => url.pathname)).toEqual(["/api/v1/auth/local", "/api/v1/auth/me"])
    expect(new Headers(calls[1]?.init.headers).get("cookie")).toBe("connect.sid=synthetic-link-session")
    expect(linkProfile).toHaveBeenCalledExactlyOnceWith(profileId, {
      userId: "91",
      sessionCookie: "connect.sid=synthetic-link-session",
      expiresAt: new Date("2026-12-23T16:00:00.000Z"),
    })
  })

  it("rejects admins and invalid credentials without persisting a session", async () => {
    const linkProfile = vi.fn(async () => undefined)
    const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/auth/local")) {
        return new Response("{}", { status: 200, headers: { "set-cookie": "connect.sid=admin-session; Path=/; Max-Age=3600" } })
      }
      return new Response(JSON.stringify({ id: "admin", permissions: 34 }), { status: 200 })
    })
    const linker = new SeerrSessionLinkClient("https://seerr.example.test", { linkProfile }, fetchImpl)
    await expect(linker.linkProfile(profileId, "admin@example.test", "synthetic-password")).resolves.toEqual({ state: "not-authorized" })
    expect(linkProfile).not.toHaveBeenCalled()

    const denied = new SeerrSessionLinkClient(
      "https://seerr.example.test",
      { linkProfile },
      async () => new Response("", { status: 403 }),
    )
    await expect(denied.linkProfile(profileId, "bad@example.test", "wrong-password")).resolves.toEqual({ state: "invalid-credentials" })
    expect(linkProfile).not.toHaveBeenCalled()
  })

  it("does not follow redirects or accept an unbounded login response", async () => {
    const linker = new SeerrSessionLinkClient(
      "https://seerr.example.test",
      { linkProfile: async () => undefined },
      async () => new Response("", { status: 302, headers: { location: "https://other.example.test" } }),
    )
    await expect(linker.linkProfile(profileId, "test@example.test", "synthetic-password")).resolves.toEqual({ state: "session-unavailable" })
  })
})
