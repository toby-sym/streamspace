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
 * Playback handoff is intentionally not included: Jellyfin's authenticated
 * media URLs need a separate, reviewed browser credential strategy.
 */
export class JellyfinLibraryAdapter {
  private readonly baseUrl: URL

  constructor(
    baseUrl: string,
    private readonly libraryId: string,
    private readonly grantForProfile: JellyfinGrantResolver,
    private readonly fetchImpl: JellyfinFetch = fetch,
  ) {
    this.baseUrl = parseTrustedHttpUrl(baseUrl, "Jellyfin URL")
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
}

function isItemsDto(value: unknown): value is JellyfinItemsDto {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function isItemDto(value: unknown): value is JellyfinItemDto {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}
