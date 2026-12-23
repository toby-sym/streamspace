import Fastify from "fastify"
import sensible from "@fastify/sensible"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Auth } from "../auth.js"
import type { Database } from "../db/index.js"
import { SeerrSessionReadClient } from "../seerr/session-client.js"
import type { RouteContext } from "./context.js"
import { registerSeerrSessionRoutes } from "./seerr-session-routes.js"

const { allowed, sessionUser } = vi.hoisted(() => ({
  allowed: vi.fn(async () => true),
  sessionUser: vi.fn(async () => ({ id: "owner", email: "owner@example.test" })),
}))

vi.mock("./helpers.js", () => ({
  canAccessProfile: allowed,
  requireUser: sessionUser,
}))

const profileId = "00000000-0000-4000-8000-000000000001"
const secondProfileId = "00000000-0000-4000-8000-000000000002"
const sessionCookie = "connect.sid=private-fixture-cookie"
const mappedSeerrUserId = "mapped-seerr-user-91"

describe("experimental Seerr session request route", () => {
  const apps: Array<Awaited<ReturnType<typeof Fastify>>> = []

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()))
    allowed.mockResolvedValue(true)
    sessionUser.mockResolvedValue({ id: "owner", email: "owner@example.test" })
    vi.clearAllMocks()
  })

  it("uses the existing Streamspace session and profile ownership guard", async () => {
    const upstreamCalls: URL[] = []
    const client = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => ({ userId: mappedSeerrUserId, sessionCookie }),
      async (input) => {
        const url = new URL(String(input))
        upstreamCalls.push(url)
        if (url.pathname.endsWith("/auth/me")) {
          return new Response(JSON.stringify({ id: mappedSeerrUserId, permissions: 32 }))
        }
        return new Response(JSON.stringify({ results: [{
          id: 321,
          type: "movie",
          status: 1,
          media: {
            title: "Synthetic request",
            mediaType: "movie",
            tmdbId: 91,
            url: "https://private.example.test/title",
          },
          requestedBy: { id: mappedSeerrUserId, email: "private@example.test" },
        }] }))
      },
    )
    const app = Fastify()
    await app.register(sensible)
    registerSeerrSessionRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      seerrSessionRead: client,
    } as RouteContext)
    apps.push(app)

    const browserApiUrl = `/v1/profiles/${profileId}/seerr/requests`
    const response = await app.inject({ method: "GET", url: browserApiUrl })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      state: "ready-for-read",
      hasMore: false,
      requests: [{
        type: "movie",
        title: "Synthetic request",
        availability: "unknown",
        requestStatus: "pending-approval",
      }],
    })
    expect(allowed).toHaveBeenCalledWith(expect.anything(), "owner", profileId)
    expect(browserApiUrl).not.toContain(sessionCookie)
    expect(browserApiUrl).not.toContain(mappedSeerrUserId)
    expect(response.body).not.toContain(sessionCookie)
    expect(response.body).not.toContain(mappedSeerrUserId)
    expect(response.body).not.toContain("private@example.test")
    expect(upstreamCalls.map((url) => url.pathname)).toEqual([
      "/api/v1/auth/me",
      "/api/v1/request",
    ])

    allowed.mockResolvedValueOnce(false)
    const denied = await app.inject({ method: "GET", url: browserApiUrl })
    expect(denied.statusCode).toBe(403)
    expect(upstreamCalls).toHaveLength(2)
  })

  it("reports per-profile readiness and unlinks only the selected profile", async () => {
    const secondUserId = "mapped-seerr-user-92"
    const secondCookie = "connect.sid=private-fixture-cookie-two"
    const grants = new Map([
      [profileId, { userId: mappedSeerrUserId, sessionCookie }],
      [secondProfileId, { userId: secondUserId, sessionCookie: secondCookie }],
    ])
    const unlinkProfile = vi.fn(async (id: string) => {
      grants.delete(id)
    })
    const resolver = Object.assign(
      async (id: string) => grants.get(id) ?? null,
      { unlinkProfile },
    )
    const fetchImpl = async (_input: URL | RequestInfo, init?: RequestInit) => {
      const cookie = new Headers(init?.headers).get("cookie")
      const userId = cookie === secondCookie ? secondUserId : mappedSeerrUserId
      return new Response(JSON.stringify({
        id: userId,
        permissions: userId === secondUserId ? 0 : 32,
      }))
    }
    const app = Fastify()
    await app.register(sensible)
    const client = new SeerrSessionReadClient("https://seerr.example.test", resolver, fetchImpl)
    registerSeerrSessionRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      seerrSessionRead: client,
    } as RouteContext)
    apps.push(app)

    const statusA = await app.inject({ url: `/v1/profiles/${profileId}/seerr/connection` })
    const statusB = await app.inject({ url: `/v1/profiles/${secondProfileId}/seerr/connection` })
    expect(statusA.json()).toEqual({ state: "ready-for-read", canUnlink: true, canLink: false })
    expect(statusB.json()).toEqual({ state: "no-request-permission", canUnlink: true, canLink: false })
    expect(statusA.body).not.toContain(sessionCookie)
    expect(statusA.body).not.toContain(mappedSeerrUserId)

    const unlinkedA = await app.inject({
      method: "DELETE",
      url: `/v1/profiles/${profileId}/seerr/connection`,
    })
    expect(unlinkedA.statusCode).toBe(200)
    expect(unlinkedA.json()).toEqual({ state: "profile-unlinked", canUnlink: false, canLink: false })
    expect(unlinkProfile).toHaveBeenCalledExactlyOnceWith(profileId)

    const statusAfterUnlinkA = await app.inject({ url: `/v1/profiles/${profileId}/seerr/connection` })
    const statusAfterUnlinkB = await app.inject({ url: `/v1/profiles/${secondProfileId}/seerr/connection` })
    expect(statusAfterUnlinkA.json()).toEqual({ state: "profile-unlinked", canUnlink: false, canLink: false })
    expect(statusAfterUnlinkB.json()).toEqual({ state: "no-request-permission", canUnlink: true, canLink: false })

    allowed.mockResolvedValueOnce(false)
    const deniedUnlinkB = await app.inject({
      method: "DELETE",
      url: `/v1/profiles/${secondProfileId}/seerr/connection`,
    })
    expect(deniedUnlinkB.statusCode).toBe(403)
    expect(unlinkProfile).toHaveBeenCalledOnce()
    expect(unlinkProfile).toHaveBeenCalledWith(profileId)
  })

  it("links only an owned profile and returns no Seerr credentials or identity", async () => {
    const linkProfile = vi.fn(async () => ({ state: "linked" as const }))
    const client = new SeerrSessionReadClient("https://seerr.example.test", async () => null)
    const app = Fastify()
    await app.register(sensible)
    registerSeerrSessionRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      seerrSessionRead: client,
      seerrSessionLink: { linkProfile } as unknown as RouteContext["seerrSessionLink"],
    } as RouteContext)
    apps.push(app)

    const response = await app.inject({
      method: "POST",
      url: `/v1/profiles/${profileId}/seerr/connection`,
      payload: { email: "profile@example.test", password: "synthetic-password" },
    })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ state: "linked" })
    expect(linkProfile).toHaveBeenCalledExactlyOnceWith(profileId, "profile@example.test", "synthetic-password")
    expect(response.body).not.toContain("synthetic-password")
    expect(response.body).not.toContain(sessionCookie)
    expect(response.body).not.toContain(mappedSeerrUserId)

    allowed.mockResolvedValueOnce(false)
    const denied = await app.inject({
      method: "POST",
      url: `/v1/profiles/${secondProfileId}/seerr/connection`,
      payload: { email: "profile@example.test", password: "synthetic-password" },
    })
    expect(denied.statusCode).toBe(403)
    expect(linkProfile).toHaveBeenCalledOnce()
  })

  it("does not expose a link route when no explicit server linker is supplied", async () => {
    const app = Fastify()
    await app.register(sensible)
    registerSeerrSessionRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      seerrSessionRead: new SeerrSessionReadClient("https://seerr.example.test", async () => null),
    } as RouteContext)
    apps.push(app)
    const response = await app.inject({
      method: "POST",
      url: `/v1/profiles/${profileId}/seerr/connection`,
      payload: { email: "profile@example.test", password: "synthetic-password" },
    })
    expect(response.statusCode).toBe(404)
    expect(response.body).not.toContain("synthetic-password")
  })

  it("keeps the experimental route absent unless a server-side reader is injected", async () => {
    const app = Fastify()
    await app.register(sensible)
    registerSeerrSessionRoutes(app, { auth: {} as Auth, db: {} as Database } as RouteContext)
    apps.push(app)
    const response = await app.inject({ url: `/v1/profiles/${profileId}/seerr/requests` })
    const connection = await app.inject({ url: `/v1/profiles/${profileId}/seerr/connection` })
    expect(response.statusCode).toBe(404)
    expect(connection.statusCode).toBe(404)
  })

  it("hides a mismatched upstream session behind an unavailable state", async () => {
    const app = Fastify()
    await app.register(sensible)
    const client = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async () => ({ userId: mappedSeerrUserId, sessionCookie }),
      async () => new Response(JSON.stringify({ id: "different-seerr-user" })),
    )
    registerSeerrSessionRoutes(app, { auth: {} as Auth, db: {} as Database, seerrSessionRead: client } as RouteContext)
    apps.push(app)
    const response = await app.inject({ url: `/v1/profiles/${profileId}/seerr/requests` })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ state: "session-unavailable", requests: [] })
    expect(response.body).not.toContain(mappedSeerrUserId)
  })
})
