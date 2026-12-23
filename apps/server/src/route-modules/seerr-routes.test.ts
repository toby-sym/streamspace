import Fastify from "fastify"
import sensible from "@fastify/sensible"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Auth } from "../auth.js"
import type { Database } from "../db/index.js"
import { SeerrClient } from "../seerr/client.js"
import { SeerrSessionReadClient } from "../seerr/session-client.js"
import { SeerrSessionRequestBoundary } from "../seerr/request-boundary.js"
import type { RouteContext } from "./context.js"
import { registerSeerrRoutes } from "./seerr-routes.js"

const { allowed, sessionUser } = vi.hoisted(() => ({
  allowed: vi.fn(async () => true),
  sessionUser: vi.fn(async () => ({ id: "owner", email: "owner@example.test" })),
}))

vi.mock("./helpers.js", () => ({
  canAccessProfile: allowed,
  requireUser: sessionUser,
}))

const profileOne = "00000000-0000-4000-8000-000000000001"
const profileTwo = "00000000-0000-4000-8000-000000000002"

describe("Seerr profile search route", () => {
  const apps: Array<Awaited<ReturnType<typeof Fastify>>> = []

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()))
    allowed.mockResolvedValue(true)
    sessionUser.mockResolvedValue({ id: "owner", email: "owner@example.test" })
    vi.clearAllMocks()
  })

  it("requires the existing session and profile ownership and accepts no client identity or URL", async () => {
    const app = Fastify()
    await app.register(sensible)
    const requests: Array<{ url: URL; init?: RequestInit }> = []
    const client = new SeerrClient(
      "https://seerr.example.test",
      "server-only-fixture-key",
      async (profileId) =>
        profileId === profileOne ? "seerr-profile-one" : profileId === profileTwo ? "seerr-profile-two" : null,
      async (input, init) => {
        const url = new URL(String(input))
        requests.push({ url, init })
        return new Response(
          JSON.stringify(
            url.pathname.endsWith("/search")
              ? { totalResults: 1, results: [{ id: 123, mediaType: "movie", title: "Fixture" }] }
              : { pageInfo: { pages: 1 }, results: [] },
          ),
          { status: 200 },
        )
      },
    )
    registerSeerrRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      seerr: client,
    } as RouteContext)
    apps.push(app)

    const response = await app.inject({ url: `/v1/profiles/${profileOne}/seerr/search?q=fixture` })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      state: "ready",
      hasMore: false,
      items: [
        {
          id: 123,
          type: "movie",
          title: "Fixture",
          availability: "unknown",
          requestStatus: "not-requested",
        },
      ],
    })
    expect(sessionUser).toHaveBeenCalledOnce()
    expect(allowed).toHaveBeenCalledWith(expect.anything(), "owner", profileOne)
    expect(requests.map(({ url }) => url.pathname)).toEqual([
      "/api/v1/search",
      "/api/v1/user/seerr-profile-one/requests",
    ])
    expect(requests.map(({ init }) => new Headers(init?.headers).get("X-Api-Key"))).toEqual([
      "server-only-fixture-key",
      "server-only-fixture-key",
    ])

    const callsBeforeUntrustedQuery = requests.length
    const withIdentity = await app.inject({
      url: `/v1/profiles/${profileOne}/seerr/search?q=fixture&userId=seerr-profile-two&baseUrl=https%3A%2F%2Fevil.example`,
    })
    expect(withIdentity.statusCode).toBe(200)
    expect(
      requests.slice(callsBeforeUntrustedQuery).map(({ url }) => url.pathname),
    ).toEqual(["/api/v1/search", "/api/v1/user/seerr-profile-one/requests"])

    allowed.mockResolvedValueOnce(false)
    const denied = await app.inject({ url: `/v1/profiles/${profileTwo}/seerr/search?q=fixture` })
    expect(denied.statusCode).toBe(403)
    expect(requests).toHaveLength(4)
  })

  it("leaves Seerr routes disabled when no server-side client is supplied", async () => {
    const app = Fastify()
    await app.register(sensible)
    registerSeerrRoutes(app, { auth: {} as Auth, db: {} as Database } as RouteContext)
    apps.push(app)

    const response = await app.inject({ url: `/v1/profiles/${profileOne}/seerr/search?q=fixture` })
    expect(response.statusCode).toBe(404)
  })

  it("searches with the selected profile's session and advertises writes only when injected", async () => {
    const app = Fastify()
    await app.register(sensible)
    const sessionCookie = "connect.sid=profile-one-cookie"
    const calls: Array<{ url: URL; cookie: string | null; apiKey: string | null }> = []
    const fetchImpl = async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input))
      calls.push({ url, cookie: new Headers(init?.headers).get("cookie"), apiKey: new Headers(init?.headers).get("X-Api-Key") })
      if (url.pathname.endsWith("/auth/me")) {
        return new Response(JSON.stringify({ id: "seerr-profile-one", permissions: 32 }), { status: 200 })
      }
      if (url.pathname.endsWith("/search")) {
        return new Response(JSON.stringify({ totalResults: 1, results: [{ id: 731577, mediaType: "movie", title: "Synthetic Movie" }] }), { status: 200 })
      }
      return new Response(JSON.stringify({ pageInfo: { pages: 1 }, results: [] }), { status: 200 })
    }
    const sessionClient = new SeerrSessionReadClient(
      "https://seerr.example.test",
      async (profileId) => profileId === profileOne
        ? { userId: "seerr-profile-one", sessionCookie }
        : { userId: "seerr-profile-two", sessionCookie: "connect.sid=profile-two-cookie" },
      fetchImpl,
    )
    const requestBoundary = new SeerrSessionRequestBoundary(
      "https://seerr.example.test",
      async (profileId) => profileId === profileOne
        ? { userId: "seerr-profile-one", sessionCookie }
        : null,
      true,
      fetchImpl,
    )
    registerSeerrRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      seerrSessionRead: sessionClient,
      seerrRequest: requestBoundary,
    } as RouteContext)
    apps.push(app)

    const response = await app.inject({ url: `/v1/profiles/${profileOne}/seerr/search?q=synthetic` })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      state: "ready",
      submissionMode: "live",
      items: [{ id: 731577, title: "Synthetic Movie", requestStatus: "not-requested" }],
    })
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/api/v1/auth/me",
      "/api/v1/search",
      "/api/v1/request",
    ])
    expect(calls.every(({ cookie }) => cookie === sessionCookie)).toBe(true)
    expect(calls.every(({ apiKey }) => apiKey === null)).toBe(true)
    expect(response.body).not.toContain(sessionCookie)
    expect(response.body).not.toContain("seerr-profile-one")

    allowed.mockResolvedValueOnce(false)
    const denied = await app.inject({ url: `/v1/profiles/${profileTwo}/seerr/search?q=synthetic` })
    expect(denied.statusCode).toBe(403)
    expect(calls).toHaveLength(3)
  })

  it("returns a generic upstream error without exposing diagnostics", async () => {
    const app = Fastify()
    await app.register(sensible)
    const client = new SeerrClient(
      "https://seerr.example.test",
      "server-only-fixture-key",
      async () => "fixture-user",
      async () => {
        throw new Error("fixture API key and private upstream URL")
      },
    )
    registerSeerrRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      seerr: client,
    } as RouteContext)
    apps.push(app)

    const response = await app.inject({ url: `/v1/profiles/${profileOne}/seerr/search?q=fixture` })

    expect(response.statusCode).toBe(502)
    expect(response.json()).toEqual({
      statusCode: 502,
      error: "Bad Gateway",
      message: "Seerr search is unavailable",
    })
    expect(response.body).not.toMatch(/fixture API key|private upstream URL/i)
  })
})
