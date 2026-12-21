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
        if (url.pathname.endsWith("/auth/me")) return new Response(JSON.stringify({ id: mappedSeerrUserId }))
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
      state: "ready",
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

  it("keeps the experimental route absent unless a server-side reader is injected", async () => {
    const app = Fastify()
    await app.register(sensible)
    registerSeerrSessionRoutes(app, { auth: {} as Auth, db: {} as Database } as RouteContext)
    apps.push(app)
    const response = await app.inject({ url: `/v1/profiles/${profileId}/seerr/requests` })
    expect(response.statusCode).toBe(404)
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
