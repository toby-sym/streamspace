import { spawnSync } from "node:child_process"
import { createServer as createHttpsServer } from "node:https"
import { createServer } from "node:http"
import { Readable } from "node:stream"
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const secure = Boolean(process.env.STREAMSPACE_PLAYBACK_SMOKE_TLS_KEY && process.env.STREAMSPACE_PLAYBACK_SMOKE_TLS_CERT)
const namedHosts = secure && process.env.STREAMSPACE_PLAYBACK_SMOKE_NAMED_HOSTS === "1"
const protocol = secure ? "https" : "http"
const appOrigin = `${protocol}://${namedHosts ? "streamspace.test" : "localhost"}:3000`
const mediaOrigin = `${protocol}://${namedHosts ? "media.streamspace.test" : "127.0.0.1"}:3001`
const addonOrigin = `${protocol}://${namedHosts ? "addon.streamspace.test" : "127.0.0.1"}:3002`
const apiOrigin = `${protocol}://${namedHosts ? "api.streamspace.test" : "127.0.0.1"}:3003`
const httpMediaOrigin = `http://${namedHosts ? "insecure-media.streamspace.test" : "127.0.0.1"}:3004`
const jellyfinBridgeEnabled = process.env.STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_BRIDGE === "1"
const progressBackend = (() => {
  const baseValue = process.env.STREAMSPACE_PLAYBACK_SMOKE_PROGRESS_API_URL ?? ""
  const accessToken = process.env.STREAMSPACE_PLAYBACK_SMOKE_PROGRESS_API_TOKEN ?? ""
  const profileOneId = process.env.STREAMSPACE_PLAYBACK_SMOKE_PROFILE_ONE_ID ?? ""
  const profileTwoId = process.env.STREAMSPACE_PLAYBACK_SMOKE_PROFILE_TWO_ID ?? ""
  if (!baseValue && !accessToken && !profileOneId && !profileTwoId) return null
  let baseUrl
  try {
    baseUrl = new URL(baseValue)
  } catch {
    throw new Error("The disposable PostgreSQL progress bridge requires a valid loopback API URL.")
  }
  if (
    baseUrl.protocol !== "http:" ||
    baseUrl.hostname !== "127.0.0.1" ||
    !baseUrl.port ||
    baseUrl.pathname !== "/" ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.search ||
    baseUrl.hash ||
    accessToken.length < 32 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(profileOneId) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(profileTwoId)
  ) {
    throw new Error("The disposable PostgreSQL progress bridge configuration is invalid.")
  }
  return {
    baseUrl: baseUrl.origin,
    accessToken,
    profileIds: new Map([
      ["local-playback-smoke-profile", profileOneId],
      ["local-playback-smoke-profile-two", profileTwoId],
    ]),
  }
})()
const jellyfinBridge = (() => {
  if (!jellyfinBridgeEnabled) return null
  const baseValue = process.env.STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_BASE_URL ?? ""
  const itemId = process.env.STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_ITEM_ID ?? ""
  const mediaSourceId = process.env.STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_MEDIA_SOURCE_ID ?? ""
  const accessToken = process.env.STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_ACCESS_TOKEN ?? ""
  let baseUrl
  try {
    baseUrl = new URL(baseValue)
  } catch {
    throw new Error("The disposable Jellyfin bridge requires a valid loopback base URL.")
  }
  if (
    baseUrl.protocol !== "http:" ||
    baseUrl.hostname !== "127.0.0.1" ||
    !baseUrl.port ||
    baseUrl.pathname !== "/" ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.search ||
    baseUrl.hash ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(itemId) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(mediaSourceId) ||
    accessToken.length < 16 ||
    accessToken.length > 512
  ) {
    throw new Error("The disposable Jellyfin bridge configuration is invalid.")
  }
  return { baseUrl: baseUrl.origin, itemId, mediaSourceId, accessToken }
})()
const tempDir = mkdtempSync(join(tmpdir(), "streamspace-playback-smoke-"))
const mediaPath = join(tempDir, "fixture.mp4")
const hlsDirectory = join(tempDir, "hls")
const hlsPlaylistPath = join(hlsDirectory, "fixture.m3u8")
mkdirSync(hlsDirectory, { recursive: true })
const tls = secure
  ? {
      key: readFileSync(process.env.STREAMSPACE_PLAYBACK_SMOKE_TLS_KEY),
      cert: readFileSync(process.env.STREAMSPACE_PLAYBACK_SMOKE_TLS_CERT),
    }
  : undefined

const generated = spawnSync(
  "ffmpeg",
  [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x180:rate=24",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000",
    "-t",
    "30",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-profile:v",
    "baseline",
    "-level",
    "3.0",
    "-pix_fmt",
    "yuv420p",
    "-g",
    "48",
    "-c:a",
    "aac",
    "-b:a",
    "64k",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
    "-shortest",
    "-y",
    mediaPath,
  ],
  { encoding: "utf8" },
)

if (generated.status !== 0) {
  rmSync(tempDir, { recursive: true, force: true })
  throw new Error(`Could not generate the H.264/AAC fixture: ${generated.stderr}`)
}

const media = readFileSync(mediaPath)
const hlsGenerated = spawnSync(
  "ffmpeg",
  [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    mediaPath,
    "-c",
    "copy",
    "-hls_time",
    "5",
    "-hls_playlist_type",
    "vod",
    "-hls_segment_filename",
    join(hlsDirectory, "segment%03d.ts"),
    hlsPlaylistPath,
  ],
  { encoding: "utf8" },
)

if (hlsGenerated.status !== 0) {
  rmSync(tempDir, { recursive: true, force: true })
  throw new Error(`Could not generate the H.264/AAC HLS fixture: ${hlsGenerated.stderr}`)
}

const hlsAssets = new Map(
  readdirSync(hlsDirectory).map((filename) => [filename, readFileSync(join(hlsDirectory, filename))]),
)
const addonId = "streamspace.local.playback-smoke"
const addonName = "Local Playback Smoke Add-on"
const mediaId = "local-playback-smoke-series"
const episodeId = "local-playback-smoke-episode"
const manifestUrl = `${addonOrigin}/manifest.json`
const series = {
  id: mediaId,
  type: "series",
  name: "Local Playback Smoke Series",
  description: "Synthetic metadata for a locally generated H.264/AAC clip.",
  videos: [
    {
      id: episodeId,
      title: "Thirty Second Playback and Seek Check",
      season: 1,
      episode: 1,
      description: "Thirty-second generated test pattern and sine tone; no public media or account data.",
      runtime: "30 sec",
      available: true,
    },
  ],
}
const manifest = {
  id: addonId,
  version: "1.0.0",
  name: addonName,
  resources: ["catalog", "meta", { name: "stream", types: ["series"] }],
  types: ["series"],
  catalogs: [
    {
      id: "search",
      type: "series",
      name: "Local playback fixture",
      extra: [{ name: "search", isRequired: true }],
    },
  ],
}
const addons = [
  {
    id: addonId,
    manifestId: addonId,
    manifestUrl,
    manifest,
    position: 0,
    enabled: true,
  },
]
// Disposable browser-smoke state only. This is an in-memory API fixture, not the
// production database or a claim about Jellyfin-backed playback persistence.
const playbackProgress = new Map()
const seerrMockRequests = new Map()

function json(response, body, status = 200) {
  response.statusCode = status
  response.setHeader("Content-Type", "application/json; charset=utf-8")
  response.setHeader("Cache-Control", "no-store")
  response.end(JSON.stringify(body))
}

function allowCors(response, credentials = false) {
  response.setHeader("Access-Control-Allow-Origin", appOrigin)
  response.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
  response.setHeader("Access-Control-Allow-Headers", "Content-Type, Range")
  response.setHeader("Access-Control-Expose-Headers", "Accept-Ranges, Content-Length, Content-Range, X-Playback-Smoke-Upstream")
  response.setHeader("Timing-Allow-Origin", appOrigin)
  response.setHeader("Vary", "Origin")
  if (credentials) response.setHeader("Access-Control-Allow-Credentials", "true")
}

function handleOptions(request, response, credentials = false) {
  allowCors(response, credentials)
  if (request.method !== "OPTIONS") return false
  response.statusCode = 204
  response.end()
  return true
}

const makeServer = (handler) => (secure ? createHttpsServer(tls, handler) : createServer(handler))

const apiServer = makeServer(async (request, response) => {
  allowCors(response, true)
  if (handleOptions(request, response, true)) return
  const url = new URL(request.url ?? "/", apiOrigin)
  console.log(`[api] ${request.method} ${url.pathname}`)

  if (url.pathname === "/api/auth/get-session") {
    const now = new Date().toISOString()
    json(response, {
      session: {
        id: "local-playback-smoke-session",
        userId: "local-playback-smoke-user",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        createdAt: now,
        updatedAt: now,
      },
      user: {
        id: "local-playback-smoke-user",
        email: "playback-smoke@example.test",
        name: "Local Playback Smoke",
        role: "owner",
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
    })
    return
  }

  if (url.pathname === "/v1/bootstrap") {
    json(response, {
      households: [
        {
          id: "local-playback-smoke-household",
          name: "Local Playback Smoke",
          role: "owner",
          profiles: [
            { id: "local-playback-smoke-profile", name: "Fixture Profile", isKids: false },
            { id: "local-playback-smoke-profile-two", name: "Fixture Profile Two", isKids: false },
            { id: "local-playback-smoke-profile-three", name: "Fixture Profile Three", isKids: false },
          ],
        },
      ],
    })
    return
  }

  if (url.pathname === "/__fixture/reset-progress" && request.method === "POST") {
    playbackProgress.clear()
    json(response, { reset: true })
    return
  }

  const progressBackendRoute = url.pathname.match(
    /^\/v1\/profiles\/(local-playback-smoke-profile(?:-two)?)\/progress(?:\/([A-Za-z0-9:_-]+))?$/,
  )
  const mappedProfileId = progressBackendRoute && progressBackend?.profileIds.get(progressBackendRoute[1])
  if (progressBackend && progressBackendRoute && mappedProfileId) {
    const method = request.method
    if (method !== "GET" && method !== "POST") {
      json(response, { message: "Unsupported disposable progress method." }, 405)
      return
    }
    const suffix = progressBackendRoute[2] ? `/${progressBackendRoute[2]}` : ""
    if (suffix && suffix !== "/operations" && suffix !== "/local-playback-smoke-episode") {
      json(response, { message: "Unsupported disposable progress path." }, 404)
      return
    }
    const upstreamUrl = new URL(`/v1/profiles/${mappedProfileId}/progress${suffix}${url.search}`, progressBackend.baseUrl)
    const chunks = []
    for await (const chunk of method === "POST" ? request : []) chunks.push(chunk)
    const body = chunks.length ? Buffer.concat(chunks) : undefined
    const upstream = await fetch(upstreamUrl, {
      method,
      headers: {
        authorization: `Bearer ${progressBackend.accessToken}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body } : {}),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined)
    if (!upstream) {
      json(response, { message: "Disposable progress service unavailable." }, 502)
      return
    }
    response.statusCode = upstream.status
    response.setHeader("Content-Type", upstream.headers.get("content-type") ?? "application/json; charset=utf-8")
    response.setHeader("Cache-Control", "no-store")
    response.end(Buffer.from(await upstream.arrayBuffer()))
    return
  }

  if (url.pathname.endsWith("/addons")) {
    json(response, { addons })
    return
  }
  const jellyfinProfile = url.pathname.match(/^\/v1\/profiles\/([^/]+)\/jellyfin\/library$/)?.[1]
  if (jellyfinProfile) {
    // Hold Profile One's response long enough for the browser smoke to switch
    // profiles while its request is still pending.
    if (jellyfinProfile === "local-playback-smoke-profile") {
      await new Promise((resolve) => setTimeout(resolve, 900))
    }
    const items =
      jellyfinProfile === "local-playback-smoke-profile"
        ? [{ id: "jellyfin:fixture-one", type: "movie", name: "Profile One Jellyfin Fixture" }]
        : jellyfinProfile === "local-playback-smoke-profile-two"
          ? [{ id: "jellyfin:fixture-two", type: "movie", name: "Profile Two Jellyfin Fixture" }]
          : undefined
    if (!items) {
      json(response, { message: "Forbidden" }, 403)
      return
    }
    json(response, { state: "ready", items })
    return
  }
  if (url.pathname.endsWith("/progress/operations") && request.method === "POST") {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    let payload
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    } catch {
      json(response, { message: "Invalid fixture progress operation" }, 400)
      return
    }
    const profileId = url.pathname.match(/^\/v1\/profiles\/([^/]+)\/progress\/operations$/)?.[1]
    const operation = payload?.operation
    if (
      (profileId !== "local-playback-smoke-profile" && profileId !== "local-playback-smoke-profile-two") ||
      operation?.type !== "upsert" ||
      operation.identity?.videoId !== "local-playback-smoke-episode"
    ) {
      json(response, { message: "Unsupported fixture progress operation" }, 400)
      return
    }
    const item = {
      ...operation.identity,
      videoId: operation.identity.videoId,
      name: operation.name,
      ...(operation.videoTitle ? { videoTitle: operation.videoTitle } : {}),
      positionMs: operation.positionMs,
      durationMs: operation.durationMs,
      watched: operation.watched,
      continueWatching: !operation.watched && operation.positionMs >= 30_000,
      dismissed: false,
      updatedAt: new Date().toISOString(),
    }
    playbackProgress.set(`${profileId}:${item.videoId}`, item)
    json(response, { accepted: true, generation: 1, revision: 1 })
    return
  }
  const progressMatch = url.pathname.match(/^\/v1\/profiles\/([^/]+)\/progress\/(.+)$/)
  if (progressMatch && request.method === "GET") {
    const [, profileId, encodedVideoId] = progressMatch
    const item = playbackProgress.get(`${profileId}:${decodeURIComponent(encodedVideoId)}`) ?? null
    json(response, { item })
    return
  }
  const progressListMatch = url.pathname.match(/^\/v1\/profiles\/([^/]+)\/progress$/)
  if (progressListMatch && request.method === "GET") {
    const profileId = progressListMatch[1]
    const items = [...playbackProgress.entries()]
      .filter(([key]) => key.startsWith(`${profileId}:`))
      .map(([, item]) => item)
    json(response, { items })
    return
  }
  if (url.pathname.endsWith("/queue")) {
    json(response, { items: [] })
    return
  }
  if (url.pathname.includes("/seerr/search")) {
    const profileId = url.pathname.match(/\/profiles\/([^/]+)\/seerr\/search/)?.[1]
    const readKey = (mediaType, mediaId) => `${profileId}:${mediaType}:${mediaId}`
    const readStatus = (mediaType, mediaId) => {
      const saved = seerrMockRequests.get(readKey(mediaType, mediaId))
      if (!saved) return undefined
      saved.refreshes += 1
      if (saved.refreshes > 1) {
        saved.availability = "available"
        saved.requestStatus = "approved"
      }
      return { availability: saved.availability, requestStatus: saved.requestStatus }
    }
    const query = url.searchParams.get("q")?.toLowerCase() ?? ""
    if (profileId !== "local-playback-smoke-profile" && profileId !== "local-playback-smoke-profile-two") {
      json(response, { message: "Forbidden" }, 403)
      return
    }
    const items = query.includes("offline")
      ? [{ id: 3, type: "movie", title: "Local unavailable request fixture", availability: "unknown", requestStatus: "not-requested" }]
      : query.includes("season")
        ? [{ id: 2, type: "series", title: "Local season request fixture", seasons: [1, 2], availability: "unknown", requestStatus: "not-requested", ...readStatus("tv", 2) }]
        : [{
          id: 1,
          type: "movie",
          title: profileId === "local-playback-smoke-profile-two" ? "Profile Two Request Fixture" : "Profile One Request Fixture",
          availability: "pending",
          requestStatus: "not-requested",
          ...readStatus("movie", 1),
        }]
    json(response, {
      state: "ready",
      items,
      hasMore: false,
      submissionMode: "mock",
    })
    return
  }
  const seerrRequestMatch = url.pathname.match(/^\/v1\/profiles\/([^/]+)\/seerr\/requests$/)
  if (seerrRequestMatch && request.method === "POST") {
    const profileId = seerrRequestMatch[1]
    if (profileId !== "local-playback-smoke-profile" && profileId !== "local-playback-smoke-profile-two") {
      json(response, { message: "Forbidden" }, 403)
      return
    }
    let body
    try {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    } catch {
      json(response, { message: "Invalid request body" }, 400)
      return
    }
    const allowedKeys = new Set(["mediaId", "mediaType", "seasons"])
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !allowedKeys.has(key))) {
      json(response, { message: "Request identity is selected by the fixture profile route." }, 400)
      return
    }
    if (body.mediaId === 3) {
      json(response, { message: "Fixture service unavailable" }, 503)
      return
    }
    if (body.mediaType === "tv" && (!Array.isArray(body.seasons) || body.seasons.length === 0 || body.seasons.some((season) => ![1, 2].includes(season)))) {
      json(response, { message: "Invalid season selection" }, 400)
      return
    }
    if (body.mediaType !== "movie" && body.mediaType !== "tv") {
      json(response, { message: "Invalid media type" }, 400)
      return
    }
    if ((body.mediaType === "movie" && ![1, 3].includes(body.mediaId)) || (body.mediaType === "tv" && body.mediaId !== 2)) {
      json(response, { message: "Unknown fixture title" }, 404)
      return
    }
    const key = `${profileId}:${body.mediaType}:${body.mediaId}`
    if (seerrMockRequests.has(key)) {
      json(response, { message: "Duplicate fixture request" }, 409)
      return
    }
    const saved = {
      refreshes: 1,
      availability: "pending",
      requestStatus: "pending-approval",
      ...(body.mediaType === "tv" ? { seasons: body.seasons } : {}),
    }
    seerrMockRequests.set(key, saved)
    json(response, {
      state: "queued",
      mediaId: body.mediaId,
      mediaType: body.mediaType,
      ...(saved.seasons ? { seasons: saved.seasons } : {}),
      availability: saved.availability,
      requestStatus: saved.requestStatus,
    }, 201)
    return
  }
  if (url.pathname.startsWith("/v1/")) {
    json(response, { items: [] })
    return
  }
  json(response, { message: "Unknown local smoke fixture endpoint." }, 404)
})

const addonServer = makeServer((request, response) => {
  allowCors(response)
  if (handleOptions(request, response)) return
  const url = new URL(request.url ?? "/", addonOrigin)
  console.log(`[addon] ${request.method} ${url.pathname}`)

  if (url.pathname === "/manifest.json") {
    json(response, manifest)
  } else if (url.pathname.startsWith("/catalog/")) {
    json(response, {
      metas: [{ id: mediaId, type: "series", name: series.name }],
    })
  } else if (url.pathname.startsWith("/meta/")) {
    json(response, { meta: series })
  } else if (url.pathname.startsWith("/stream/")) {
    json(response, {
      streams: [
        {
          name: `Generated H.264/AAC ${secure ? "HTTPS" : "HTTP"} fixture`,
          description: `Thirty-second synthetic clip served directly from a separate ${protocol.toUpperCase()} origin.`,
          url: `${mediaOrigin}/fixture.mp4`,
        },
        {
          name: `Generated H.264/AAC HLS ${secure ? "HTTPS" : "HTTP"} fixture`,
          description: `Synthetic HLS playlist and segments served directly from a separate ${protocol.toUpperCase()} origin.`,
          url: `${mediaOrigin}/fixture.m3u8`,
        },
        {
          name: "Generated HTTP-only fixture",
          description: "Synthetic direct source available only over HTTP to exercise secure-page guidance.",
          url: `${httpMediaOrigin}/fixture.mp4`,
        },
        ...(jellyfinBridge
          ? [{
              name: "Synthetic Jellyfin H.264/AAC via local test bridge",
              description: "Generated disposable Jellyfin media streamed through a local test-only bridge; not the production delivery path.",
              url: `${appOrigin}/__fixture/jellyfin/fixture.mp4`,
            }]
          : []),
      ],
    })
  } else if (url.pathname.startsWith("/subtitles/")) {
    json(response, { subtitles: [] })
  } else {
    json(response, { message: "Unknown local add-on fixture endpoint." }, 404)
  }
})

const jellyfinBridgeServer = jellyfinBridge
  ? createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1:3005")
      if (url.pathname !== "/__fixture/jellyfin/fixture.mp4" || url.search) {
        response.statusCode = 404
        response.end()
        return
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.statusCode = 405
        response.setHeader("Allow", "GET, HEAD")
        response.end()
        return
      }
      const range = request.headers.range
      if (range && !/^bytes=\d+-\d*$/.test(range)) {
        response.statusCode = 416
        response.end()
        return
      }
      const upstreamUrl = new URL(
        `/Videos/${encodeURIComponent(jellyfinBridge.itemId)}/stream`,
        jellyfinBridge.baseUrl,
      )
      upstreamUrl.searchParams.set("static", "true")
      upstreamUrl.searchParams.set("MediaSourceId", jellyfinBridge.mediaSourceId)
      void (async () => {
        try {
          const upstream = await fetch(upstreamUrl, {
            method: request.method,
            headers: {
              authorization: `MediaBrowser Token="${jellyfinBridge.accessToken}"`,
              ...(range ? { range } : {}),
            },
            signal: AbortSignal.timeout(30_000),
          })
          if ((range && upstream.status !== 206) || (!range && upstream.status !== 200 && upstream.status !== 206)) {
            console.log(`[jellyfin-bridge] rejected upstream status=${upstream.status} range=${range ? "yes" : "no"}`)
            response.statusCode = 502
            response.end()
            return
          }
          response.statusCode = upstream.status
          response.setHeader("X-Playback-Smoke-Upstream", "disposable-jellyfin")
          for (const header of ["content-type", "content-length", "content-range", "accept-ranges", "last-modified"]) {
            const value = upstream.headers.get(header)
            if (value) response.setHeader(header, value)
          }
          let forwardedBytes = 0
          if (request.method === "HEAD" || !upstream.body) {
            response.end()
            console.log(`[jellyfin-bridge] upstream=${upstream.status} method=HEAD range=${range ? "yes" : "no"}`)
            return
          }
          const body = Readable.fromWeb(upstream.body)
          body.on("data", (chunk) => { forwardedBytes += chunk.length })
          body.once("end", () => {
            console.log(`[jellyfin-bridge] upstream=${upstream.status} range=${range ? "yes" : "no"} bytes=${forwardedBytes}`)
          })
          body.once("error", () => {
            if (!response.writableEnded) response.destroy()
          })
          response.once("close", () => {
            if (!response.writableEnded) body.destroy()
          })
          body.pipe(response)
        } catch {
          console.log("[jellyfin-bridge] upstream request failed")
          if (!response.writableEnded) {
            response.statusCode = 502
            response.end()
          }
        }
      })()
    })
  : undefined

const mediaServer = makeServer((request, response) => {
  allowCors(response)
  response.setHeader("Cache-Control", "no-store")
  response.setHeader("Cross-Origin-Resource-Policy", "cross-origin")

  if (handleOptions(request, response)) return
  const pathname = new URL(request.url ?? "/", mediaOrigin).pathname
  if (pathname === "/fixture.mp4") {
    response.setHeader("Content-Type", "video/mp4")
    response.setHeader("Accept-Ranges", "bytes")
  } else {
    const filename = pathname.slice(1)
    const asset = hlsAssets.get(filename)
    if (!asset) {
      response.statusCode = 404
      response.end()
      return
    }
    response.setHeader(
      "Content-Type",
      filename.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp2t",
    )
    console.log(`[media] ${request.method} ${filename}`)
    response.statusCode = 200
    response.setHeader("Content-Length", asset.length)
    response.end(request.method === "HEAD" ? undefined : asset)
    return
  }

  const requestedRange = request.headers.range
  console.log(`[media] ${request.method} /fixture.mp4${requestedRange ? ` range=${requestedRange}` : ""}`)
  if (requestedRange) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(requestedRange)
    if (!match) {
      response.statusCode = 416
      response.end()
      return
    }
    const start = Number(match[1])
    const end = Math.min(match[2] ? Number(match[2]) : media.length - 1, media.length - 1)
    if (start >= media.length || end < start) {
      response.statusCode = 416
      response.setHeader("Content-Range", `bytes */${media.length}`)
      response.end()
      return
    }
    response.statusCode = 206
    response.setHeader("Content-Range", `bytes ${start}-${end}/${media.length}`)
    response.setHeader("Content-Length", end - start + 1)
    response.end(request.method === "HEAD" ? undefined : media.subarray(start, end + 1))
    return
  }

  response.statusCode = 200
  response.setHeader("Content-Length", media.length)
  response.end(request.method === "HEAD" ? undefined : media)
})

const httpMediaServer = secure
  ? createServer((request, response) => {
      response.setHeader("Content-Type", "video/mp4")
      response.setHeader("Accept-Ranges", "bytes")
      response.setHeader("Cache-Control", "no-store")
      if (new URL(request.url ?? "/", httpMediaOrigin).pathname !== "/fixture.mp4") {
        response.statusCode = 404
        response.end()
        return
      }
      console.log(`[http-media] ${request.method} /fixture.mp4`)
      response.statusCode = 200
      response.setHeader("Content-Length", media.length)
      response.end(request.method === "HEAD" ? undefined : media)
    })
  : undefined

const servers = [apiServer, addonServer, mediaServer, ...(httpMediaServer ? [httpMediaServer] : []), ...(jellyfinBridgeServer ? [jellyfinBridgeServer] : [])]
await Promise.all(
  servers.map(
    (server, index) =>
      new Promise((resolve, reject) => {
        server.once("error", reject)
        const port = [3003, 3002, 3001, 3004, 3005][index]
        server.listen(port, server === jellyfinBridgeServer ? "127.0.0.1" : "0.0.0.0", resolve)
      }),
  ),
)

console.log(`Generated H.264/AAC fixture: ${statSync(mediaPath).size} bytes`)
console.log(`Generated H.264/AAC HLS fixture: ${hlsAssets.size} playlist/segment files`)
console.log(`Synthetic API: ${apiOrigin}; add-on: ${addonOrigin}; direct MP4: ${mediaOrigin}/fixture.mp4; HLS: ${mediaOrigin}/fixture.m3u8`)
if (secure) console.log(`HTTP-only synthetic source: ${httpMediaOrigin}/fixture.mp4`)
console.log(`Open ${appOrigin}/playback-smoke.html after starting the Streamspace Vite dev server.`)
console.log("All accounts, API responses, add-on responses and media are disposable local fixtures.")

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  const closed = Promise.all(
    servers.map((server) => new Promise((resolve) => server.close(resolve))),
  )
  servers.forEach((server) => server.closeAllConnections())
  await closed
  rmSync(tempDir, { recursive: true, force: true })
  process.exit(0)
}
process.on("SIGINT", () => void shutdown())
process.on("SIGTERM", () => void shutdown())
