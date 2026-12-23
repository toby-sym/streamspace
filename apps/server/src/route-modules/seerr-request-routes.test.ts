import Fastify from "fastify"
import sensible from "@fastify/sensible"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Auth } from "../auth.js"
import type { Database } from "../db/index.js"
import { SeerrSessionRequestBoundary } from "../seerr/request-boundary.js"
import type { RouteContext } from "./context.js"
import { registerSeerrRequestRoutes } from "./seerr-request-routes.js"

const { allowed, sessionUser } = vi.hoisted(() => ({
  allowed: vi.fn(async () => true),
  sessionUser: vi.fn(async () => ({ id: "owner", email: "owner@example.test" })),
}))

vi.mock("./helpers.js", () => ({
  canAccessProfile: allowed,
  requireUser: sessionUser,
}))

const profileId = "00000000-0000-4000-8000-000000000001"
const cookie = "connect.sid=synthetic-session-cookie"
const userId = "seerr-user-19"

function jsonResponse(status: number, body: unknown = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

describe("default-off Seerr profile request route", () => {
  const apps: Array<Awaited<ReturnType<typeof Fastify>>> = []

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()))
    allowed.mockResolvedValue(true)
    sessionUser.mockResolvedValue({ id: "owner", email: "owner@example.test" })
    vi.clearAllMocks()
  })

  it("leaves the write route absent unless a server boundary is injected", async () => {
    const app = Fastify()
    await app.register(sensible)
    registerSeerrRequestRoutes(app, { auth: {} as Auth, db: {} as Database } as RouteContext)
    apps.push(app)
    const response = await app.inject({
      method: "POST",
      url: `/v1/profiles/${profileId}/seerr/requests`,
      payload: { mediaId: 77, mediaType: "movie" },
    })
    expect(response.statusCode).toBe(404)
  })

  it("checks Streamspace ownership before the mapped Seerr session and sends only allowlisted request data", async () => {
    const calls: Array<{ url: URL; init?: RequestInit }> = []
    const boundary = new SeerrSessionRequestBoundary(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      true,
      async (resource, init) => {
        const url = new URL(String(resource))
        calls.push({ url, init })
        return url.pathname.endsWith("/auth/me")
          ? jsonResponse(200, { id: userId, permissions: 32 })
          : jsonResponse(201)
      },
    )
    const app = Fastify()
    await app.register(sensible)
    registerSeerrRequestRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      seerrRequest: boundary,
    } as RouteContext)
    apps.push(app)

    const invalidShape = await app.inject({
      method: "POST",
      url: `/v1/profiles/${profileId}/seerr/requests`,
      payload: { mediaId: 77, mediaType: "movie", seasons: [1] },
    })
    expect(invalidShape.statusCode).toBe(200)
    expect(invalidShape.json()).toEqual({ state: "not-authorized" })
    expect(calls).toHaveLength(0)

    const response = await app.inject({
      method: "POST",
      url: `/v1/profiles/${profileId}/seerr/requests`,
      payload: { mediaId: 77, mediaType: "movie" },
    })
    expect(response.statusCode).toBe(200)
    expect(response.json(), JSON.stringify(calls.map(({ url, init }) => ({ path: url.pathname, method: init?.method })))).toEqual({ state: "submitted" })
    expect(allowed).toHaveBeenCalledWith(expect.anything(), "owner", profileId)
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/api/v1/auth/me",
      "/api/v1/request",
    ])
    expect(calls[1]?.init?.method).toBe("POST")
    expect(calls[1]?.init?.body).toBe(JSON.stringify({ mediaType: "movie", mediaId: 77 }))
    expect(response.body).not.toContain(userId)
    expect(response.body).not.toContain(cookie)

    allowed.mockResolvedValueOnce(false)
    const denied = await app.inject({
      method: "POST",
      url: `/v1/profiles/${profileId}/seerr/requests`,
      payload: { mediaId: 78, mediaType: "movie" },
    })
    expect(denied.statusCode).toBe(403)
    expect(calls).toHaveLength(2)
  })

  it("enforces the explicit disabled boundary and selected seasons", async () => {
    const fetchImpl = vi.fn(async (resource: URL | RequestInfo) => {
      const url = new URL(String(resource))
      return url.pathname.endsWith("/auth/me")
        ? jsonResponse(200, { id: userId, permissions: 524_288 })
        : jsonResponse(201)
    })
    const disabled = new SeerrSessionRequestBoundary(
      "https://seerr.example.test",
      async () => ({ userId, sessionCookie: cookie }),
      undefined,
      fetchImpl,
    )
    const disabledApp = Fastify()
    await disabledApp.register(sensible)
    registerSeerrRequestRoutes(disabledApp, {
      auth: {} as Auth,
      db: {} as Database,
      seerrRequest: disabled,
    } as RouteContext)
    apps.push(disabledApp)

    const off = await disabledApp.inject({
      method: "POST",
      url: `/v1/profiles/${profileId}/seerr/requests`,
      payload: { mediaId: 88, mediaType: "tv", seasons: [1, 3] },
    })
    expect(off.json()).toEqual({ state: "disabled" })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
