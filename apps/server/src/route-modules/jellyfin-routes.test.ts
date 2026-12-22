import Fastify from "fastify"
import sensible from "@fastify/sensible"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Auth } from "../auth.js"
import type { Database } from "../db/index.js"
import { JellyfinLibraryAdapter } from "../jellyfin/library.js"
import type { RouteContext } from "./context.js"
import { registerJellyfinRoutes } from "./jellyfin-routes.js"

const { allowed, sessionUser } = vi.hoisted(() => ({
  allowed: vi.fn(async () => true),
  sessionUser: vi.fn(async () => ({ id: "owner", email: "owner@example.test" })),
}))

vi.mock("./helpers.js", () => ({
  canAccessProfile: allowed,
  requireUser: sessionUser,
}))

const profileId = "00000000-0000-4000-8000-000000000001"

describe("Jellyfin profile library route", () => {
  const apps: Array<Awaited<ReturnType<typeof Fastify>>> = []

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()))
    allowed.mockResolvedValue(true)
    sessionUser.mockResolvedValue({ id: "owner", email: "owner@example.test" })
    vi.clearAllMocks()
  })

  it("requires the existing Streamspace session and profile ownership", async () => {
    const app = Fastify()
    await app.register(sensible)
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "fixture-library-one",
      async () => ({
        userId: "jf-profile-user",
        accessToken: "server-only-fixture-token",
      }),
      async () =>
        new Response(JSON.stringify({ Items: [{ Id: "one", Name: "Fixture", Type: "Movie" }] })),
    )
    registerJellyfinRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      jellyfin: adapter,
    } as RouteContext)
    apps.push(app)

    const response = await app.inject({ url: `/v1/profiles/${profileId}/jellyfin/library` })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      state: "ready",
      items: [{ id: "jellyfin:one", type: "movie", name: "Fixture" }],
    })
    expect(response.body).not.toContain("server-only-fixture-token")
    expect(sessionUser).toHaveBeenCalledOnce()
    expect(allowed).toHaveBeenCalledWith(expect.anything(), "owner", profileId)

    allowed.mockResolvedValueOnce(false)
    const denied = await app.inject({ url: `/v1/profiles/${profileId}/jellyfin/library` })
    expect(denied.statusCode).toBe(403)
  })

  it("leaves the route disabled when no opt-in adapter is supplied", async () => {
    const app = Fastify()
    await app.register(sensible)
    registerJellyfinRoutes(app, { auth: {} as Auth, db: {} as Database } as RouteContext)
    apps.push(app)

    const response = await app.inject({ url: `/v1/profiles/${profileId}/jellyfin/library` })
    expect(response.statusCode).toBe(404)
  })

  it("distinguishes an enabled adapter with an unlinked profile", async () => {
    const app = Fastify()
    await app.register(sensible)
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "fixture-library-one",
      async () => null,
      async () => {
        throw new Error("a profile without a grant must not fetch")
      },
    )
    registerJellyfinRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      jellyfin: adapter,
    } as RouteContext)
    apps.push(app)

    const response = await app.inject({ url: `/v1/profiles/${profileId}/jellyfin/library` })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ state: "profile-unlinked", items: [] })
  })

  it("keeps playback capability behind session and profile entitlement and returns only a state", async () => {
    const app = Fastify()
    await app.register(sensible)
    const requests: URL[] = []
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "fixture-library-one",
      async () => ({ userId: "fixture-jellyfin-user", accessToken: "server-only-fixture-token" }),
      async (input) => {
        const url = new URL(String(input))
        requests.push(url)
        return new Response(
          JSON.stringify(
            url.pathname.endsWith("/Items")
              ? { Items: [{ Id: "fixture-movie", Name: "Fixture Movie", Type: "Movie" }] }
              : {
                  MediaSources: [
                    {
                      SupportsDirectPlay: true,
                      Path: "/private/movie.mkv",
                      TranscodingUrl: "https://jellyfin.example.test/stream?api_key=private",
                    },
                  ],
                },
          ),
          { status: 200 },
        )
      },
    )
    registerJellyfinRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      jellyfin: adapter,
    } as RouteContext)
    apps.push(app)

    const url = `/v1/profiles/${profileId}/jellyfin/library/jellyfin:fixture-movie/playback-capability`
    const response = await app.inject({ method: "POST", url, payload: {} })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ state: "direct-play" })
    expect(response.body).not.toMatch(/private|movie\.mkv|api_key|server-only-fixture-token/i)
    expect(sessionUser).toHaveBeenCalledOnce()
    expect(allowed).toHaveBeenCalledWith(expect.anything(), "owner", profileId)
    expect(requests).toHaveLength(2)

    allowed.mockResolvedValueOnce(false)
    const denied = await app.inject({ method: "POST", url, payload: {} })
    expect(denied.statusCode).toBe(403)
    expect(requests).toHaveLength(2)
  })

  it("returns a generic upstream error without exposing credential-bearing diagnostics", async () => {
    const app = Fastify()
    await app.register(sensible)
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "fixture-library-one",
      async () => ({
        userId: "jf-profile-user",
        accessToken: "server-only-fixture-token",
      }),
      async () => {
        throw new Error("fixture-token in failing URL")
      },
    )
    registerJellyfinRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      jellyfin: adapter,
    } as RouteContext)
    apps.push(app)

    const response = await app.inject({ url: `/v1/profiles/${profileId}/jellyfin/library` })
    expect(response.statusCode).toBe(502)
    expect(response.json()).toEqual({
      statusCode: 502,
      error: "Bad Gateway",
      message: "Jellyfin library is unavailable",
    })
    expect(response.body).not.toContain("fixture-token")
  })

  it("returns a generic library-unavailable response when a profile grant is expired", async () => {
    const app = Fastify()
    await app.register(sensible)
    const adapter = new JellyfinLibraryAdapter(
      "https://jellyfin.example.test",
      "fixture-library-one",
      async () => ({
        userId: "jf-profile-user",
        accessToken: "expired-server-only-fixture-token",
      }),
      async () => new Response("expired-server-only-fixture-token", { status: 401 }),
    )
    registerJellyfinRoutes(app, {
      auth: {} as Auth,
      db: {} as Database,
      jellyfin: adapter,
    } as RouteContext)
    apps.push(app)

    const response = await app.inject({ url: `/v1/profiles/${profileId}/jellyfin/library` })
    expect(response.statusCode).toBe(502)
    expect(response.json()).toEqual({
      statusCode: 502,
      error: "Bad Gateway",
      message: "Jellyfin library is unavailable",
    })
    expect(response.body).not.toContain("expired-server-only-fixture-token")
  })

})
