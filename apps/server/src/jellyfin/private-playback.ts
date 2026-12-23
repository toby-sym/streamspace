import { Type } from "@sinclair/typebox"
import type { FastifyInstance } from "fastify"
import { and, eq, sql } from "drizzle-orm"
import { watchProgress } from "../db/schema.js"
import { parseTrustedHttpUrl } from "../url-security.js"
import type { Auth } from "../auth.js"
import type { Database } from "../db/index.js"
import type { JellyfinProfileGrant } from "./library.js"
import { canAccessProfile, requireUser, toProgressItem } from "../route-modules/helpers.js"

const MAX_RANGE_BYTES = 8 * 1024 * 1024
const PAGE_SIZE = 100

export type PrivateJellyfinGrantResolver = (profileId: string) => Promise<JellyfinProfileGrant | null>
export type AuthorizedSessionProfileResolver = (
  sessionId: string,
  userId: string,
  profileId: string,
) => boolean | Promise<boolean>

export interface PrivateJellyfinPlaybackOptions {
  /** Immutable server configuration; never read from a request header, URL, or query. */
  jellyfinOrigin: string
  libraryId: string
  grantForProfile: PrivateJellyfinGrantResolver
  /** Rechecks the authenticated session and the requested profile's grant. */
  isAuthorizedSessionProfile: AuthorizedSessionProfileResolver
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

type JellyfinListedItem = {
  Container?: unknown
  MediaStreams?: unknown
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

  /** Check the authoritative selected-profile binding for a signed-in session. */
  async isAuthorizedSessionProfile(
    sessionId: string,
    userId: string,
    profileId: string,
  ): Promise<boolean> {
    return Boolean(
      sessionId && userId &&
      await this.options.isAuthorizedSessionProfile(sessionId, userId, profileId),
    )
  }

  /**
   * Resolves one profile-owned, library-listed H.264/AAC MP4 source on demand,
   * then fetches a single bounded byte range. Credentials stay in server-side
   * Authorization headers.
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

    const listed = await this.itemInConfiguredLibrary(grant, itemUuid)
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
    const source = findSupportedSource(playback.MediaSources, listed)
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
    const parsedContentRange = contentRange && parseContentRange(contentRange)
    if (
      !contentRange ||
      !parsedContentRange ||
      parsedContentRange.start !== range.start ||
      parsedContentRange.end < parsedContentRange.start ||
      parsedContentRange.end > range.end
    ) {
      await mediaResponse.body?.cancel().catch(() => undefined)
      return "unavailable"
    }
    const contentLength = mediaResponse.headers.get("content-length")
    const expectedLength = parsedContentRange.end - parsedContentRange.start + 1
    if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) !== expectedLength)) {
      await mediaResponse.body?.cancel().catch(() => undefined)
      return "unavailable"
    }
    if (expectedLength > MAX_RANGE_BYTES) {
      await mediaResponse.body?.cancel().catch(() => undefined)
      return "unsupported"
    }

    const body = await readBoundedBody(mediaResponse, expectedLength)
    if (!body || body.length !== expectedLength) return "unavailable"
    return { status: 206, body, contentRange }
  }

  /** Confirm an item is still listed for this profile without requesting media bytes. */
  async authorizeItem(profileId: string, itemId: string): Promise<PlaybackFailure | "ready"> {
    const itemUuid = parseItemId(itemId)
    if (!itemUuid) return "not-found"
    const grant = await this.options.grantForProfile(profileId).catch(() => null)
    if (!validGrant(grant)) return "revoked"
    const listed = await this.itemInConfiguredLibrary(grant, itemUuid)
    if (listed === "unavailable") return "unavailable"
    if (!listed) return "not-found"
    const currentGrant = await this.options.grantForProfile(profileId).catch(() => null)
    if (
      !validGrant(currentGrant) ||
      currentGrant.userId !== grant.userId ||
      currentGrant.accessToken !== grant.accessToken
    ) return "revoked"
    return "ready"
  }

  private async itemInConfiguredLibrary(
    grant: JellyfinProfileGrant,
    itemUuid: string,
  ): Promise<JellyfinListedItem | false | "unavailable"> {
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
      const listedItem = result.Items.find((entry) => (
        entry && typeof entry === "object" &&
        (entry as { Id?: unknown }).Id === itemUuid &&
        (entry as { Type?: unknown }).Type === "Movie"
      ))
      if (listedItem && typeof listedItem === "object") {
        const item = listedItem as JellyfinListedItem
        return { Container: item.Container, MediaStreams: item.MediaStreams }
      }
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
 * Explicit registration for a separately constructed private HTTPS entrypoint.
 * This function does not make a listener private: its caller must establish and
 * verify that ingress boundary. It is not called from buildApp/registerRoutes.
 */
export function registerPrivateJellyfinPlaybackRoutes(
  privateEntry: FastifyInstance,
  context: PrivateJellyfinPlaybackContext,
): void {
  const privateProgressPath = "/private/jellyfin/:profileId/:itemId/progress"
  const progressParams = Type.Object({
    profileId: Type.String({ format: "uuid" }),
    itemId: Type.String({ minLength: 1, maxLength: 140 }),
  })
  privateEntry.get(
    privateProgressPath,
    { schema: { params: progressParams } },
    async (request, reply) => {
      if (request.headers.authorization || Object.keys(request.query as Record<string, unknown>).length > 0) {
        return reply.badRequest("Use the signed-in session cookie without query parameters")
      }
      const user = await requireUser(request, reply, context.auth)
      if (!user) return
      const { profileId, itemId } = request.params as { profileId: string; itemId: string }
      if (!(await canAccessProfile(context.db, user.id, profileId))) return reply.forbidden()
      if (!user.sessionId || !(await context.playback.isAuthorizedSessionProfile(user.sessionId, user.id, profileId))) {
        return reply.forbidden()
      }
      const access = await context.playback.authorizeItem(profileId, itemId)
      if (access !== "ready") {
        if (access === "revoked") return reply.unauthorized("Jellyfin access is no longer available")
        if (access === "unavailable") return reply.badGateway("Private Jellyfin library is unavailable")
        return reply.notFound("Jellyfin item not found")
      }
      if (
        !(await canAccessProfile(context.db, user.id, profileId)) ||
        !user.sessionId ||
        !(await context.playback.isAuthorizedSessionProfile(user.sessionId, user.id, profileId))
      ) return reply.forbidden()
      const videoId = itemId
      const [item] = await context.db
        .select()
        .from(watchProgress)
        .where(and(eq(watchProgress.profileId, profileId), eq(watchProgress.videoId, videoId)))
        .limit(1)
      return { item: item ? toProgressItem(item) : null }
    },
  )
  privateEntry.put(
    privateProgressPath,
    {
      schema: {
        params: progressParams,
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 500 }),
          positionMs: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
          durationMs: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
          checkpointSessionId: Type.String({ minLength: 1, maxLength: 200 }),
          checkpointSequence: Type.Integer({ minimum: 1 }),
          checkpointUpdatedAt: Type.String({ format: "date-time" }),
        }, { additionalProperties: false }),
      },
    },
    async (request, reply) => {
      if (request.headers.authorization || Object.keys(request.query as Record<string, unknown>).length > 0) {
        return reply.badRequest("Use the signed-in session cookie without query parameters")
      }
      const user = await requireUser(request, reply, context.auth)
      if (!user) return
      const { profileId, itemId } = request.params as { profileId: string; itemId: string }
      if (!(await canAccessProfile(context.db, user.id, profileId))) return reply.forbidden()
      if (!user.sessionId || !(await context.playback.isAuthorizedSessionProfile(user.sessionId, user.id, profileId))) {
        return reply.forbidden()
      }
      const access = await context.playback.authorizeItem(profileId, itemId)
      if (access !== "ready") {
        if (access === "revoked") return reply.unauthorized("Jellyfin access is no longer available")
        if (access === "unavailable") return reply.badGateway("Private Jellyfin library is unavailable")
        return reply.notFound("Jellyfin item not found")
      }

      const body = request.body as {
        name: string
        positionMs: number
        durationMs: number
        checkpointSessionId: string
        checkpointSequence: number
        checkpointUpdatedAt: string
      }
      const timestamp = Date.parse(body.checkpointUpdatedAt)
      if (!Number.isFinite(timestamp) || timestamp > Date.now() + 60_000) {
        return reply.code(400).send({ state: "invalid-checkpoint" })
      }
      const videoId = itemId
      const [existing] = await context.db
        .select()
        .from(watchProgress)
        .where(and(eq(watchProgress.profileId, profileId), eq(watchProgress.videoId, videoId)))
        .limit(1)
      if (existing && (
        (existing.checkpointUpdatedAt && timestamp < existing.checkpointUpdatedAt.getTime()) ||
        (existing.checkpointSessionId === body.checkpointSessionId &&
          existing.checkpointSequence !== null &&
          body.checkpointSequence <= existing.checkpointSequence)
      )) return reply.code(409).send({ state: "stale-progress" })

      if (
        !(await canAccessProfile(context.db, user.id, profileId)) ||
        !user.sessionId ||
        !(await context.playback.isAuthorizedSessionProfile(user.sessionId, user.id, profileId)) ||
        (await context.playback.authorizeItem(profileId, itemId)) !== "ready"
      ) return reply.forbidden()

      const watched = body.positionMs / body.durationMs >= 0.9
      const continueWatching = watched || body.positionMs >= 1000 || existing?.continueWatching === true
      const values = {
        profileId,
        videoId,
        mediaType: "movie",
        mediaId: itemId,
        name: body.name.trim(),
        positionMs: watched ? body.durationMs : body.positionMs,
        durationMs: body.durationMs,
        watched,
        dismissed: existing?.dismissed ?? false,
        continueWatching,
        checkpointSessionId: body.checkpointSessionId,
        checkpointSequence: body.checkpointSequence,
        checkpointUpdatedAt: new Date(timestamp),
        updatedAt: new Date(),
      }
      const [item] = await context.db
        .insert(watchProgress)
        .values(values)
        .onConflictDoUpdate({
          target: [watchProgress.profileId, watchProgress.videoId],
          set: values,
          setWhere: sql`
            ${watchProgress.checkpointUpdatedAt} IS NULL
            OR excluded.checkpoint_updated_at > ${watchProgress.checkpointUpdatedAt}
            OR (
              excluded.checkpoint_updated_at = ${watchProgress.checkpointUpdatedAt}
              AND (
                ${watchProgress.checkpointSessionId} IS DISTINCT FROM excluded.checkpoint_session_id
                OR ${watchProgress.checkpointSequence} IS NULL
                OR excluded.checkpoint_sequence > ${watchProgress.checkpointSequence}
              )
            )
          `,
        })
        .returning()
      if (!item) return reply.code(409).send({ state: "stale-progress" })
      return { item: toProgressItem(item) }
    },
  )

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
      if (!user.sessionId || !(await context.playback.isAuthorizedSessionProfile(user.sessionId, user.id, profileId))) {
        return reply.forbidden()
      }

      const result = await context.playback.range(profileId, itemId, range)
      // Recheck membership and active profile after upstream negotiation and
      // immediately before returning bytes, so account/profile changes during
      // the Range request cannot authorize a stale response.
      if (
        !(await canAccessProfile(context.db, user.id, profileId)) ||
        !user.sessionId ||
        !(await context.playback.isAuthorizedSessionProfile(user.sessionId, user.id, profileId))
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

function parseContentRange(value: string): { start: number; end: number } | undefined {
  const match = /^bytes (\d+)-(\d+)\/(?:\d+|\*)$/i.exec(value.trim())
  if (!match) return undefined
  const start = Number(match[1])
  const end = Number(match[2])
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && end >= start
    ? { start, end }
    : undefined
}

async function readBoundedBody(response: Response, maximumBytes: number): Promise<Buffer | undefined> {
  if (!response.body) return undefined
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maximumBytes) {
        await reader.cancel().catch(() => undefined)
        return undefined
      }
      chunks.push(value)
    }
  } catch {
    await reader.cancel().catch(() => undefined)
    return undefined
  }
  return Buffer.concat(chunks, total)
}

function validGrant(value: JellyfinProfileGrant | null): value is JellyfinProfileGrant {
  return Boolean(
    value &&
    typeof value.userId === "string" && /^[A-Za-z0-9-]{1,128}$/.test(value.userId) &&
    typeof value.accessToken === "string" && value.accessToken.length > 0 && value.accessToken.length <= 4096,
  )
}

function isSupportedMp4Container(value: unknown): boolean {
  if (typeof value !== "string") return false
  return value.toLowerCase().split(",").some((part) => ["mp4", "m4v"].includes(part.trim()))
}

function findSupportedSource(value: unknown, listedItem: JellyfinListedItem): JellyfinMediaSource | undefined {
  if (!Array.isArray(value)) return undefined
  return value.find((entry): entry is JellyfinMediaSource => {
    if (!entry || typeof entry !== "object") return false
    const source = entry as JellyfinMediaSource
    if (source.SupportsDirectPlay !== true) return false
    const container = typeof source.Container === "string" ? source.Container : listedItem.Container
    if (!isSupportedMp4Container(container)) return false
    const sourceStreams = Array.isArray(source.MediaStreams) ? source.MediaStreams : []
    const listedStreams = Array.isArray(listedItem.MediaStreams) ? listedItem.MediaStreams : []
    const candidates = sourceStreams.length > 0 ? sourceStreams : listedStreams
    const streams = candidates.filter((stream): stream is JellyfinMediaStream => (
      Boolean(stream && typeof stream === "object")
    ))
    return streams.some((stream) => stream.Type === "Video" && typeof stream.Codec === "string" && stream.Codec.toLowerCase() === "h264") &&
      streams.some((stream) => stream.Type === "Audio" && typeof stream.Codec === "string" && stream.Codec.toLowerCase() === "aac")
  })
}
