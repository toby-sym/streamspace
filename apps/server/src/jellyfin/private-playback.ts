import { Type } from "@sinclair/typebox"
import type { FastifyInstance } from "fastify"
import { parseTrustedHttpUrl } from "../url-security.js"
import type { Auth } from "../auth.js"
import type { Database } from "../db/index.js"
import type { JellyfinProfileGrant } from "./library.js"
import { canAccessProfile, requireUser } from "../route-modules/helpers.js"

const MAX_RANGE_BYTES = 8 * 1024 * 1024
const PAGE_SIZE = 100

export type PrivateJellyfinGrantResolver = (profileId: string) => Promise<JellyfinProfileGrant | null>
export type ActiveProfileResolver = (sessionId: string, profileId: string) => boolean | Promise<boolean>

export interface PrivateJellyfinPlaybackOptions {
  /** Immutable server configuration; never read from a request header, URL, or query. */
  jellyfinOrigin: string
  libraryId: string
  grantForProfile: PrivateJellyfinGrantResolver
  /** Server-owned profile selection is required on each media request. */
  isActiveProfile: ActiveProfileResolver
  fetchImpl?: typeof fetch
  allowPrivateComposeHttp?: boolean
}

export interface PrivateJellyfinPlaybackContext {
  auth: Auth
  db: Database
  playback: PrivateJellyfinPlaybackAdapter
}

type JellyfinPlaybackInfo = {
  MediaSources?: unknown
}

type JellyfinMediaSource = {
  Id?: unknown
  Container?: unknown
  SupportsDirectPlay?: unknown
  MediaStreams?: unknown
}

type JellyfinMediaStream = {
  Type?: unknown
  Codec?: unknown
}

type ParsedRange = { start: number; end: number }

type PlaybackFailure = "not-found" | "unavailable" | "unsupported" | "revoked"

export class PrivateJellyfinPlaybackAdapter {
  private readonly origin: URL
  private readonly fetchImpl: typeof fetch

  constructor(
    private readonly options: PrivateJellyfinPlaybackOptions,
  ) {
    this.origin = parsePinnedOrigin(options.jellyfinOrigin, options.allowPrivateComposeHttp === true)
    if (!options.libraryId.trim()) throw new Error("Jellyfin library ID is required")
    this.origin.pathname = this.origin.pathname.replace(/\/$/, "") + "/"
    this.origin.search = ""
    this.origin.hash = ""
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  /**
   * Resolves one profile-owned, library-listed H.264/AAC MP4 source on demand,
   * then fetches a single bounded byte range. Credentials stay in server-side
   * Authorization headers. This adapter is inert until an operator explicitly
   * registers its routes on a private Fastify entrypoint.
   */
  async range(
    profileId: string,
    itemId: string,
    requestedRange: string,
  ): Promise<{ status: 206; body: Buffer; contentRange: string } | PlaybackFailure> {
    const range = parseAndBoundRange(requestedRange)
    if (!range) return "unsupported"
    const itemUuid = parseItemId(itemId)
    if (!itemUuid) return "not-found"

    let grant = await this.options.grantForProfile(profileId).catch(() => null)
    if (!validGrant(grant)) return "revoked"

    const listed = await this.itemIsInConfiguredLibrary(grant, itemUuid)
    if (listed === "unavailable") return "unavailable"
    if (!listed) return "not-found"

    grant = await this.options.grantForProfile(profileId).catch(() => null)
    if (!validGrant(grant)) return "revoked"
    const playbackInfoUrl = new URL(`Items/${encodeURIComponent(itemUuid)}/PlaybackInfo`, this.origin)
    playbackInfoUrl.searchParams.set("UserId", grant.userId)
    const playbackResponse = await this.fetchUpstream(
      playbackInfoUrl,
      grant.accessToken,
      "POST",
      JSON.stringify({
        UserId: grant.userId,
        EnableDirectPlay: true,
        EnableDirectStream: false,
        EnableTranscoding: false,
        AutoOpenLiveStream: false,
      }),
      "application/json",
    )
    if (!playbackResponse || !playbackResponse.ok) return "unavailable"

    let playback: JellyfinPlaybackInfo
    try {
      playback = await playbackResponse.json() as JellyfinPlaybackInfo
    } catch {
      return "unavailable"
    }
    const source = findSupportedSource(playback.MediaSources)
    if (!source) return "unsupported"
    if (typeof source.Id !== "string" || !/^[A-Za-z0-9-]{1,128}$/.test(source.Id)) return "unsupported"

    // Re-resolve the grant immediately before using it for bytes. A removed or
    // changed grant between negotiation and media transfer must stop playback.
    const currentGrant = await this.options.grantForProfile(profileId).catch(() => null)
    if (!validGrant(currentGrant) || currentGrant.userId !== grant.userId || currentGrant.accessToken !== grant.accessToken) {
      return "revoked"
    }

    const mediaUrl = new URL(`Videos/${encodeURIComponent(itemUuid)}/stream`, this.origin)
    mediaUrl.searchParams.set("static", "true")
    mediaUrl.searchParams.set("MediaSourceId", source.Id)
    const mediaResponse = await this.fetchUpstream(
      mediaUrl,
      currentGrant.accessToken,
      "GET",
      undefined,
      undefined,
      `bytes=${range.start}-${range.end}`,
    )
    if (!mediaResponse || mediaResponse.status !== 206) {
      await mediaResponse?.body?.cancel().catch(() => undefined)
      return "unavailable"
    }

    const contentRange = mediaResponse.headers.get("content-range")
    if (!contentRange || !/^bytes \d+-\d+\/(?:\d+|\*)$/i.test(contentRange)) {
      await mediaResponse.body?.cancel().catch(() => undefined)
      return "unavailable"
    }
    const contentLength = mediaResponse.headers.get("content-length")
    if (contentLength && Number(contentLength) > MAX_RANGE_BYTES) {
      await mediaResponse.body?.cancel().catch(() => undefined)
      return "unsupported"
    }

    let body: Buffer
    try {
      body = Buffer.from(await mediaResponse.arrayBuffer())
    } catch {
      return "unavailable"
    }
    if (body.length > MAX_RANGE_BYTES) return "unsupported"
    return { status: 206, body, contentRange }
  }

  private async itemIsInConfiguredLibrary(
    grant: JellyfinProfileGrant,
    itemUuid: string,
  ): Promise<boolean | "unavailable"> {
    for (let startIndex = 0; startIndex < 10_000; startIndex += PAGE_SIZE) {
      const url = new URL(`Users/${encodeURIComponent(grant.userId)}/Items`, this.origin)
      url.searchParams.set("ParentId", this.options.libraryId)
      url.searchParams.set("IncludeItemTypes", "Movie")
      url.searchParams.set("Recursive", "true")
      url.searchParams.set("Fields", "MediaStreams")
      url.searchParams.set("StartIndex", String(startIndex))
      url.searchParams.set("Limit", String(PAGE_SIZE))
      const response = await this.fetchUpstream(url, grant.accessToken, "GET")
      if (!response?.ok) return "unavailable"
      let body: unknown
      try {
        body = await response.json()
      } catch {
        return "unavailable"
      }
      if (!body || typeof body !== "object" || !Array.isArray((body as { Items?: unknown }).Items)) return "unavailable"
      const result = body as { Items: unknown[]; TotalRecordCount?: unknown }
      if (result.Items.some((entry) => (
        entry && typeof entry === "object" &&
        (entry as { Id?: unknown }).Id === itemUuid &&
        (entry as { Type?: unknown }).Type === "Movie"
      ))) return true
      const next = startIndex + result.Items.length
      const total = typeof result.TotalRecordCount === "number" ? result.TotalRecordCount : next
      if (result.Items.length === 0 || next >= total || result.Items.length < PAGE_SIZE) return false
    }
    return false
  }

  private async fetchUpstream(
    url: URL,
    token: string,
    method: "GET" | "POST",
    body?: string,
    contentType?: string,
    range?: string,
  ): Promise<Response | undefined> {
    try {
      const response = await this.fetchImpl(url, {
        method,
        headers: {
          accept: method === "POST" ? "application/json" : "*/*",
          authorization: `MediaBrowser Token="${token}"`,
          ...(contentType ? { "content-type": contentType } : {}),
          ...(range ? { range } : {}),
        },
        ...(body ? { body } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      })
      // Redirects are rejected: the configured origin is the only host allowed
      // to receive the server-side Jellyfin grant.
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined)
        return undefined
      }
      return response
    } catch {
      return undefined
    }
  }
}

/**
 * Explicitly attach to a separately constructed private HTTPS entrypoint.
 * This function is never called from buildApp/registerRoutes.
 */
export function registerPrivateJellyfinPlaybackRoutes(
  privateEntry: FastifyInstance,
  context: PrivateJellyfinPlaybackContext,
): void {
  privateEntry.get(
    "/private/jellyfin/:profileId/:itemId",
    {
      schema: {
        params: Type.Object({
          profileId: Type.String({ format: "uuid" }),
          itemId: Type.String({ minLength: 1, maxLength: 140 }),
        }),
      },
    },
    async (request, reply) => {
      if (request.headers.authorization) return reply.badRequest("Use the signed-in session cookie")
      const query = request.query as Record<string, unknown>
      if (Object.keys(query).length > 0) return reply.badRequest("Query parameters are not accepted")
      const range = request.headers.range
      if (typeof range !== "string") return reply.code(416).send({ state: "range-required" })

      const user = await requireUser(request, reply, context.auth)
      if (!user) return
      const { profileId, itemId } = request.params as { profileId: string; itemId: string }
      if (!(await canAccessProfile(context.db, user.id, profileId))) return reply.forbidden()
      if (!user.sessionId || !(await context.playback["options"].isActiveProfile(user.sessionId, profileId))) {
        return reply.forbidden()
      }

      const result = await context.playback.range(profileId, itemId, range)
      // Recheck membership and active profile after upstream negotiation and
      // immediately before returning bytes, so account/profile changes during
      // the Range request cannot authorize a stale response.
      if (
        !(await canAccessProfile(context.db, user.id, profileId)) ||
        !user.sessionId ||
        !(await context.playback["options"].isActiveProfile(user.sessionId, profileId))
      ) return reply.forbidden()

      if (result === "not-found") return reply.notFound("Jellyfin item not found")
      if (result === "revoked") return reply.unauthorized("Jellyfin access is no longer available")
      if (result === "unsupported") return reply.code(415).send({ state: "unsupported" })
      if (result === "unavailable") return reply.badGateway("Private Jellyfin media is unavailable")
      return reply
        .code(result.status)
        .header("cache-control", "private, no-store")
        .header("content-type", "video/mp4")
        .header("content-range", result.contentRange)
        .header("accept-ranges", "bytes")
        .header("x-content-type-options", "nosniff")
        .send(result.body)
    },
  )
}

function parsePinnedOrigin(value: string, allowPrivateComposeHttp: boolean): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error("Private Jellyfin origin is invalid")
  }
  if (allowPrivateComposeHttp && value === "http://jellyfin:8096") return url
  return parseTrustedHttpUrl(value, "Private Jellyfin origin")
}

function parseItemId(value: string): string | null {
  if (!value.startsWith("jellyfin:")) return null
  const id = value.slice("jellyfin:".length)
  return /^[A-Za-z0-9-]{1,128}$/.test(id) ? id : null
}

function parseAndBoundRange(value: string): ParsedRange | undefined {
  const match = /^bytes=(\d+)-(\d*)$/i.exec(value.trim())
  if (!match) return undefined
  const start = Number(match[1])
  const requestedEnd = match[2] === "" ? start + MAX_RANGE_BYTES - 1 : Number(match[2])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || requestedEnd < start) return undefined
  return { start, end: Math.min(requestedEnd, start + MAX_RANGE_BYTES - 1) }
}

function validGrant(value: JellyfinProfileGrant | null): value is JellyfinProfileGrant {
  return Boolean(value && /^[A-Za-z0-9-]{1,128}$/.test(value.userId) && value.accessToken.length > 0)
}

function findSupportedSource(value: unknown): JellyfinMediaSource | undefined {
  if (!Array.isArray(value)) return undefined
  return value.find((entry): entry is JellyfinMediaSource => {
    if (!entry || typeof entry !== "object") return false
    const source = entry as JellyfinMediaSource
    if (source.SupportsDirectPlay !== true) return false
    if (typeof source.Container !== "string" || !["mp4", "m4v"].includes(source.Container.toLowerCase())) return false
    if (!Array.isArray(source.MediaStreams)) return false
    const streams = source.MediaStreams.filter((stream): stream is JellyfinMediaStream => (
      Boolean(stream && typeof stream === "object")
    ))
    return streams.some((stream) => stream.Type === "Video" && typeof stream.Codec === "string" && stream.Codec.toLowerCase() === "h264") &&
      streams.some((stream) => stream.Type === "Audio" && typeof stream.Codec === "string" && stream.Codec.toLowerCase() === "aac")
  })
}
