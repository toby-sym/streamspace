import Fastify from "fastify"
import sensible from "@fastify/sensible"
import { describe, expect, it } from "vitest"
import { PrivateJellyfinPlaybackAdapter, registerPrivateJellyfinPlaybackRoutes } from "./private-playback.js"

const profileA = "00000000-0000-4000-8000-000000000001"
const profileB = "00000000-0000-4000-8000-000000000002"
const itemId = "jellyfin:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
const upstreamId = itemId.slice("jellyfin:".length)
const tokenA = "synthetic-profile-a-token"
const tokenB = "synthetic-profile-b-token"

function playbackInfo(overrides: Record<string, unknown> = {}) {
  return {
    MediaSources: [{
      Id: "source-a",
      Container: "mov,mp4,m4a,3gp,3g2,mj2",
      SupportsDirectPlay: true,
      MediaStreams: [
        { Type: "Video", Codec: "h264" },
        { Type: "Audio", Codec: "aac" },
      ],
      ...overrides,
    }],
  }
}

function adapter(
  fetchImpl: typeof fetch,
  grants: Record<string, { userId: string; accessToken: string } | null> = {
    [profileA]: { userId: "jellyfin-user-a", accessToken: tokenA },
    [profileB]: { userId: "jellyfin-user-b", accessToken: tokenB },
  },
  authorizedSessionProfile: (sessionId: string, userId: string, profileId: string) => boolean = () => true,
) {
  return new PrivateJellyfinPlaybackAdapter({
    jellyfinOrigin: "https://jellyfin.example.test",
    libraryId: "configured-library",
    grantForProfile: async (profileId) => grants[profileId] ?? null,
    isAuthorizedSessionProfile: authorizedSessionProfile,
    fetchImpl,
  })
}

describe("private Jellyfin playback adapter", () => {
  it("resolves only a listed direct-play H.264/AAC MP4 and returns one bounded range", async () => {
    const requests: Array<{ url: URL; init?: RequestInit }> = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      requests.push({ url, init })
      if (url.pathname.endsWith("/Items")) {
        return Response.json({ Items: [{ Id: upstreamId, Type: "Movie" }], TotalRecordCount: 1 })
      }
      if (url.pathname.endsWith("/PlaybackInfo")) return Response.json(playbackInfo())
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 206,
        headers: { "content-range": "bytes 0-3/10", "content-length": "4", "content-type": "video/mp4" },
      })
    }
    const playback = adapter(fetchImpl)
    const result = await playback.range(profileA, itemId, "bytes=0-3")

    expect(result).toMatchObject({ status: 206, contentRange: "bytes 0-3/10" })
    expect(result !== "not-found" && result !== "unavailable" && result !== "unsupported" && result !== "revoked" ? [...result.body] : []).toEqual([1, 2, 3, 4])
    expect(requests).toHaveLength(3)
    expect(requests[0]?.url.searchParams.get("ParentId")).toBe("configured-library")
    expect(requests[1]?.url.searchParams.get("UserId")).toBe("jellyfin-user-a")
    expect(requests.every(({ init }) => init?.redirect === "manual")).toBe(true)
    expect(requests.every(({ init }) => new Headers(init?.headers).get("authorization") === `MediaBrowser Token="${tokenA}"`)).toBe(true)
    expect(JSON.stringify(result)).not.toContain(tokenA)
  })

  it("uses authorized listed codec metadata when PlaybackInfo omits its media streams", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith("/Items")) {
        return Response.json({
          Items: [{
            Id: upstreamId,
            Type: "Movie",
            Container: "mov,mp4,m4a,3gp,3g2,mj2",
            MediaStreams: [
              { Type: "Video", Codec: "h264" },
              { Type: "Audio", Codec: "aac" },
            ],
          }],
          TotalRecordCount: 1,
        })
      }
      if (url.pathname.endsWith("/PlaybackInfo")) {
        return Response.json({
          MediaSources: [{ Id: "source-a", Container: "mov,mp4,m4a,3gp,3g2,mj2", SupportsDirectPlay: true }],
        })
      }
      return new Response(new Uint8Array([1]), {
        status: 206,
        headers: { "content-range": "bytes 0-0/10" },
      })
    }
    const result = await adapter(fetchImpl).range(profileA, itemId, "bytes=0-0")
    expect(result).toMatchObject({ status: 206, contentRange: "bytes 0-0/10" })
  })

  it("rejects items outside the configured library before playback negotiation", async () => {
    let playbackInfoCalls = 0
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith("/PlaybackInfo")) playbackInfoCalls += 1
      return Response.json(url.pathname.endsWith("/Items")
        ? { Items: [], TotalRecordCount: 0 }
        : playbackInfo())
    }
    await expect(adapter(fetchImpl).range(profileA, itemId, "bytes=0-3")).resolves.toBe("not-found")
    expect(playbackInfoCalls).toBe(0)
  })

  it("does not fetch bytes when the selected source is not a supported direct-play MP4", async () => {
    let mediaCalls = 0
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith("/Items")) return Response.json({ Items: [{ Id: upstreamId, Type: "Movie" }], TotalRecordCount: 1 })
      if (url.pathname.endsWith("/PlaybackInfo")) {
        return Response.json(playbackInfo({ Container: "mkv", SupportsDirectPlay: true }))
      }
      mediaCalls += 1
      return new Response(null, { status: 500 })
    }
    await expect(adapter(fetchImpl).range(profileA, itemId, "bytes=0-3")).resolves.toBe("unsupported")
    expect(mediaCalls).toBe(0)
  })

  it("rechecks the profile grant before requesting media bytes", async () => {
    let grantLookups = 0
    let mediaCalls = 0
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith("/Items")) return Response.json({ Items: [{ Id: upstreamId, Type: "Movie" }], TotalRecordCount: 1 })
      if (url.pathname.endsWith("/PlaybackInfo")) return Response.json(playbackInfo())
      mediaCalls += 1
      return new Response(new Uint8Array([1]), { status: 206, headers: { "content-range": "bytes 0-0/10" } })
    }
    // Revoke the grant at the next profile lookup after listing and negotiation.
    const revocable = new PrivateJellyfinPlaybackAdapter({
      jellyfinOrigin: "https://jellyfin.example.test",
      libraryId: "configured-library",
      grantForProfile: async () => ++grantLookups < 3
        ? { userId: "jellyfin-user-a", accessToken: tokenA }
        : null,
      isAuthorizedSessionProfile: () => true,
      fetchImpl,
    })
    await expect(revocable.range(profileA, itemId, "bytes=0-0")).resolves.toBe("revoked")
    expect(mediaCalls).toBe(0)
  })

  it("rejects unbounded, multi-range, and mismatched upstream byte ranges", async () => {
    let mediaCalls = 0
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith("/Items")) return Response.json({ Items: [{ Id: upstreamId, Type: "Movie" }], TotalRecordCount: 1 })
      if (url.pathname.endsWith("/PlaybackInfo")) return Response.json(playbackInfo())
      mediaCalls += 1
      return new Response(new Uint8Array([1, 2]), { status: 206, headers: { "content-range": "bytes 1-2/10" } })
    }
    const playback = adapter(fetchImpl)
    await expect(playback.range(profileA, itemId, "bytes=0-1,4-5")).resolves.toBe("unsupported")
    await expect(playback.range(profileA, itemId, "bytes=-5")).resolves.toBe("unsupported")
    await expect(playback.range(profileA, itemId, "bytes=0-1")).resolves.toBe("unavailable")
    expect(mediaCalls).toBe(1)
  })


  it("denies an inactive or unowned profile before any media request", async () => {
    const app = Fastify()
    await app.register(sensible)
    let membershipChecks = 0
    const query = {
      from() { return this },
      innerJoin() { return this },
      where() { return this },
      limit: async () => ++membershipChecks === 1 ? [{ id: profileA }] : [],
    }
    const database = { select: () => query }
    const auth = {
      api: {
        getSession: async () => ({
          user: { id: "streamspace-user-a", email: "a@example.test" },
          session: { id: "streamspace-session-a", createdAt: new Date() },
        }),
      },
    }
    let upstreamCalls = 0
    const fetchImpl: typeof fetch = async () => {
      upstreamCalls += 1
      return new Response(null, { status: 500 })
    }
    const playback = adapter(fetchImpl, undefined, (_sessionId, activeId) => activeId === profileB)
    registerPrivateJellyfinPlaybackRoutes(app, {
      auth: auth as never,
      db: database as never,
      playback,
    })
    await app.ready()
    const inactive = await app.inject({
      method: "GET",
      url: `/private/jellyfin/${profileA}/${itemId}`,
      headers: { range: "bytes=0-1", cookie: "streamspace-session=synthetic" },
    })
    expect(inactive.statusCode).toBe(403)
    const foreign = await app.inject({
      method: "GET",
      url: `/private/jellyfin/${profileB}/${itemId}`,
      headers: { range: "bytes=0-1", cookie: "streamspace-session=synthetic" },
    })
    expect(foreign.statusCode).toBe(403)
    expect(upstreamCalls).toBe(0)
    await app.close()
  })

  it("keeps profile grants isolated and requires an authorized session and profile", async () => {
    const calls: string[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      calls.push(String(new Headers(init?.headers).get("authorization")))
      if (url.pathname.endsWith("/Items")) return Response.json({ Items: [{ Id: upstreamId, Type: "Movie" }], TotalRecordCount: 1 })
      if (url.pathname.endsWith("/PlaybackInfo")) return Response.json(playbackInfo())
      return new Response(new Uint8Array([1]), { status: 206, headers: { "content-range": "bytes 0-0/10" } })
    }
    const playback = adapter(fetchImpl, undefined, (sessionId, userId, profileId) => (
      sessionId === "session-b" && userId === "user-b" && profileId === profileB
    ))
    expect(await playback.isAuthorizedSessionProfile("session-a", "user-a", profileA)).toBe(false)
    expect(await playback.isAuthorizedSessionProfile("session-b", "user-b", profileB)).toBe(true)
    await playback.range(profileB, itemId, "bytes=0-0")
    expect(calls.every((value) => value === `MediaBrowser Token="${tokenB}"`)).toBe(true)
    expect(JSON.stringify(calls)).not.toContain(tokenA)
  })
})
