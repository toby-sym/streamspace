import { parseTrustedHttpUrl } from "../url-security.js"

/** Jellyfin library data safe to return to the signed-in Streamspace client. */
export interface JellyfinLibraryItem {
  id: string
  type: "movie" | "series"
  name: string
  description?: string
  releaseInfo?: string
  runtime?: string
}

export type JellyfinPlaybackCapability =
  | { state: "direct-play" }
  | { state: "direct-stream" }
  | { state: "transcode-needed" }
  | { state: "unsupported" }
  | { state: "not-found" }

interface JellyfinItemDto {
  Id?: unknown
  Name?: unknown
  Type?: unknown
  Overview?: unknown
  ProductionYear?: unknown
  RunTimeTicks?: unknown
}

interface JellyfinItemsDto {
  Items?: unknown
  TotalRecordCount?: unknown
}

interface JellyfinPlaybackInfoDto {
  MediaSources?: unknown
}

interface JellyfinMediaSourceCapabilityDto {
  SupportsDirectPlay?: unknown
  SupportsDirectStream?: unknown
  SupportsTranscoding?: unknown
}

/** A user-scoped grant resolved on the server for this Streamspace profile. */
export interface JellyfinProfileGrant {
  userId: string
  accessToken: string
}

export type JellyfinGrantResolver = (profileId: string) => Promise<JellyfinProfileGrant | null>
export type JellyfinFetch = typeof fetch

/**
 * Reads library metadata using a per-profile Jellyfin user token. The token is
 * sent only in an Authorization header and is never part of a URL or response.
 * Playback URLs are intentionally not returned. A browser transport needs a
 * separate, reviewed credential strategy beyond this capability-only check.
 */
export class JellyfinLibraryAdapter {
  private readonly baseUrl: URL

  constructor(
    baseUrl: string,
    private readonly libraryId: string,
    private readonly grantForProfile: JellyfinGrantResolver,
    private readonly fetchImpl: JellyfinFetch = fetch,
    allowPrivateComposeHttp = false,
  ) {
    this.baseUrl = parseJellyfinBaseUrl(baseUrl, allowPrivateComposeHttp)
    if (!libraryId.trim()) throw new Error("Jellyfin library ID is required")
    this.baseUrl.pathname = `${this.baseUrl.pathname.replace(/\/$/, "")}/`
    this.baseUrl.search = ""
    this.baseUrl.hash = ""
  }

  async listMovies(profileId: string): Promise<JellyfinLibraryItem[] | null> {
    const grant = await this.grantForProfile(profileId)
    if (!grant || !grant.userId || !grant.accessToken) return null

    const rawItems: JellyfinItemDto[] = []
    const pageSize = 100
    for (let startIndex = 0; startIndex < 10_000;) {
      const url = new URL(`Users/${encodeURIComponent(grant.userId)}/Items`, this.baseUrl)
      url.searchParams.set("ParentId", this.libraryId)
      url.searchParams.set("IncludeItemTypes", "Movie")
      url.searchParams.set("Recursive", "true")
      url.searchParams.set("Fields", "Overview,ProductionYear,RunTimeTicks")
      url.searchParams.set("StartIndex", String(startIndex))
      url.searchParams.set("Limit", String(pageSize))

      let response: Response
      try {
        response = await this.fetchImpl(url, {
          headers: {
            accept: "application/json",
            authorization: `MediaBrowser Token="${grant.accessToken}"`,
          },
          signal: AbortSignal.timeout(8_000),
        })
      } catch {
        throw new Error("Jellyfin library request failed")
      }
      if (!response.ok) throw new Error(`Jellyfin library request failed (${response.status})`)

      let body: unknown
      try {
        body = await response.json()
      } catch {
        throw new Error("Jellyfin returned an invalid library response")
      }
      if (!isItemsDto(body) || !Array.isArray(body.Items)) {
        throw new Error("Jellyfin returned an invalid library response")
      }
      const page = body.Items.filter(isItemDto)
      rawItems.push(...page)
      const nextIndex = startIndex + page.length
      const hasTotal =
        typeof body.TotalRecordCount === "number" && Number.isFinite(body.TotalRecordCount)
      const total = hasTotal ? (body.TotalRecordCount as number) : nextIndex
      if (!page.length || nextIndex >= total || (!hasTotal && page.length < pageSize)) break
      startIndex = nextIndex
    }

    return rawItems.flatMap((item) => {
      if (
        !isItemDto(item) ||
        item.Type !== "Movie" ||
        !nonEmptyString(item.Id) ||
        !nonEmptyString(item.Name)
      ) {
        return []
      }
      const runtime =
        typeof item.RunTimeTicks === "number" && Number.isFinite(item.RunTimeTicks)
          ? `${Math.max(1, Math.round(item.RunTimeTicks / 600_000_000))} min`
          : undefined
      return [
        {
          id: `jellyfin:${item.Id}`,
          type: "movie" as const,
          name: item.Name,
          ...(nonEmptyString(item.Overview) ? { description: item.Overview } : {}),
          ...(typeof item.ProductionYear === "number"
            ? { releaseInfo: String(item.ProductionYear) }
            : {}),
          ...(runtime ? { runtime } : {}),
        },
      ]
    })
  }

  /**
   * Ask Jellyfin for capability-only playback negotiation after proving that
   * this user can see the requested item inside the configured library.
   */
  async playbackCapability(
    profileId: string,
    appItemId: string,
  ): Promise<JellyfinPlaybackCapability | null> {
    const grant = await this.grantForProfile(profileId)
    if (!grant || !grant.userId || !grant.accessToken) return null

    const upstreamItemId = parseJellyfinItemId(appItemId)
    if (!upstreamItemId) return { state: "not-found" }

    let libraryItems: JellyfinLibraryItem[] | null
    try {
      // Keep membership checks on the same ParentId-filtered path as browse.
      // Jellyfin can prioritize an Ids query over ParentId and expose a
      // foreign item to playback negotiation even when the user cannot list
      // that item's library.
      libraryItems = await this.listMovies(profileId)
    } catch (error) {
      // Jellyfin may answer 404 when an item is hidden by the user's library
      // policy. Treat that as an absent item, without probing playback info.
      if (error instanceof Error && /^Jellyfin (?:library )?request failed \(404\)$/.test(error.message)) {
        return { state: "not-found" }
      }
      throw error
    }
    if (!libraryItems?.some((item) => item.id === appItemId)) {
      return { state: "not-found" }
    }

    const playbackUrl = new URL(
      `Items/${encodeURIComponent(upstreamItemId)}/PlaybackInfo`,
      this.baseUrl,
    )
    playbackUrl.searchParams.set("UserId", grant.userId)
    const playbackInfo = await this.fetchJson(
      playbackUrl,
      grant.accessToken,
      "POST",
      {
        UserId: grant.userId,
        EnableDirectPlay: true,
        EnableDirectStream: true,
        EnableTranscoding: true,
        AutoOpenLiveStream: false,
      },
    )
    if (!isPlaybackInfoDto(playbackInfo) || !Array.isArray(playbackInfo.MediaSources)) {
      throw new Error("Jellyfin returned an invalid playback response")
    }

    const sources = playbackInfo.MediaSources.filter(isMediaSourceCapabilityDto)
    if (sources.some((source) => source.SupportsDirectPlay === true)) {
      return { state: "direct-play" }
    }
    if (sources.some((source) => source.SupportsDirectStream === true)) {
      return { state: "direct-stream" }
    }
    if (sources.some((source) => source.SupportsTranscoding === true)) {
      return { state: "transcode-needed" }
    }
    return { state: "unsupported" }
  }

  private async fetchJson(
    url: URL,
    accessToken: string,
    method: "GET" | "POST",
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: {
          accept: "application/json",
          authorization: `MediaBrowser Token="${accessToken}"`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(8_000),
      })
    } catch {
      throw new Error("Jellyfin request failed")
    }
    if (!response.ok) throw new Error(`Jellyfin request failed (${response.status})`)
    try {
      return await response.json()
    } catch {
      throw new Error("Jellyfin returned an invalid response")
    }
  }
}

function parseJellyfinBaseUrl(value: string, allowPrivateComposeHttp: boolean): URL {
  if (allowPrivateComposeHttp) {
    let candidate: URL | undefined
    try {
      candidate = new URL(value)
    } catch {
      // Let the shared URL validator provide the standard malformed URL error.
    }
    if (candidate?.hostname === "jellyfin") {
      if (
        candidate.protocol !== "http:" ||
        candidate.port !== "8096" ||
        candidate.username ||
        candidate.password ||
        candidate.pathname !== "/" ||
        candidate.search ||
        candidate.hash
      ) {
        throw new Error("Jellyfin URL must not contain credentials, a path, or query data, and must use the exact private Compose service URL")
      }
      return candidate
    }
  }
  return parseTrustedHttpUrl(value, "Jellyfin URL")
}

function parseJellyfinItemId(appItemId: string): string | null {
  if (!appItemId.startsWith("jellyfin:")) return null
  const itemId = appItemId.slice("jellyfin:".length)
  return itemId && !itemId.includes("/") ? itemId : null
}

function isItemsDto(value: unknown): value is JellyfinItemsDto {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function isItemDto(value: unknown): value is JellyfinItemDto {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function isPlaybackInfoDto(value: unknown): value is JellyfinPlaybackInfoDto {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function isMediaSourceCapabilityDto(value: unknown): value is JellyfinMediaSourceCapabilityDto {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}
