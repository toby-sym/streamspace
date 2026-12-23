import { parseTrustedHttpUrl } from "../url-security.js"

export type SeerrAvailability =
  | "unknown"
  | "pending"
  | "processing"
  | "partially-available"
  | "available"
  | "deleted"

export type SeerrRequestStatus =
  | "not-requested"
  | "pending-approval"
  | "approved"
  | "declined"
  | "unknown"

export interface SeerrSearchItem {
  id: number
  type: "movie" | "series"
  title: string
  overview?: string
  availability: SeerrAvailability
  requestStatus: SeerrRequestStatus
}

export interface SeerrProfileSearch {
  state: "ready"
  items: SeerrSearchItem[]
  hasMore: boolean
}

interface SeerrSearchDto {
  results?: unknown
  totalResults?: unknown
}

interface SeerrUserRequestsDto {
  results?: unknown
  pageInfo?: unknown
}

interface SeerrRequestDto {
  status?: unknown
  type?: unknown
  media?: unknown
}

interface SeerrMediaDto {
  tmdbId?: unknown
  mediaType?: unknown
}

interface SeerrSearchItemDto {
  id?: unknown
  mediaType?: unknown
  title?: unknown
  name?: unknown
  overview?: unknown
  mediaInfo?: unknown
}

interface SeerrMediaInfoDto {
  status?: unknown
}

/** Server-side mapping from Streamspace profile to Seerr user identity. */
export type SeerrUserResolver = (profileId: string) => Promise<string | null>
export type SeerrFetch = typeof fetch

/**
 * Read-only Seerr search and request status. The API key and Seerr user ID are
 * resolved server-side and never returned to the Streamspace client.
 */
export class SeerrClient {
  private readonly baseUrl: URL

  constructor(
    baseUrl: string,
    private readonly apiKey: string,
    private readonly userForProfile: SeerrUserResolver,
    private readonly fetchImpl: SeerrFetch = fetch,
  ) {
    this.baseUrl = parseTrustedHttpUrl(baseUrl, "Seerr URL")
    if (!apiKey.trim()) throw new Error("Seerr API key is required")
    this.baseUrl.pathname = `${this.baseUrl.pathname.replace(/\/$/, "")}/`
    this.baseUrl.search = ""
    this.baseUrl.hash = ""
  }

  async searchForProfile(profileId: string, query: string): Promise<SeerrProfileSearch | null> {
    const normalizedQuery = query.trim()
    if (!normalizedQuery || normalizedQuery.length > 100) {
      throw new Error("Seerr search query must be between 1 and 100 characters")
    }
    const userId = await this.userForProfile(profileId)
    if (!userId) return null

    const searchUrl = new URL("api/v1/search", this.baseUrl)
    searchUrl.searchParams.set("query", normalizedQuery)
    searchUrl.searchParams.set("page", "1")
    // Seerr rejects '+' in its raw query validator, before decoding spaces.
    searchUrl.search = searchUrl.search.replace(/\+/g, "%20")
    const requestsUrl = new URL(
      `api/v1/user/${encodeURIComponent(userId)}/requests`,
      this.baseUrl,
    )
    requestsUrl.searchParams.set("take", "100")
    requestsUrl.searchParams.set("skip", "0")

    const [searchResponse, requestsResponse] = await Promise.all([
      this.fetchJson(searchUrl),
      this.fetchJson(requestsUrl),
    ])
    if (!isSeerrSearchDto(searchResponse) || !Array.isArray(searchResponse.results)) {
      throw new Error("Seerr returned an invalid search response")
    }
    if (!isSeerrUserRequestsDto(requestsResponse) || !Array.isArray(requestsResponse.results)) {
      throw new Error("Seerr returned an invalid request response")
    }

    const requestStatusByItem = new Map<string, SeerrRequestStatus>()
    const requestStatusById = new Map<number, SeerrRequestStatus[]>()
    for (const value of requestsResponse.results) {
      if (!isSeerrRequestDto(value) || !isObject(value.media)) continue
      const media = value.media as SeerrMediaDto
      const type = seerrType(value.type) ?? seerrType(media.mediaType)
      if (!positiveInteger(media.tmdbId)) continue
      const status = requestStatus(value.status)
      if (type) {
        requestStatusByItem.set(itemKey(type, media.tmdbId), status)
      } else {
        requestStatusById.set(media.tmdbId, [...(requestStatusById.get(media.tmdbId) ?? []), status])
      }
    }

    const rawResults = searchResponse.results
    const totalResults =
      typeof searchResponse.totalResults === "number" && Number.isFinite(searchResponse.totalResults)
        ? Math.max(0, searchResponse.totalResults)
        : rawResults.length
    const searchTypesById = new Map<number, Set<string>>()
    for (const value of rawResults) {
      if (!isSeerrSearchItemDto(value) || !positiveInteger(value.id)) continue
      const type = seerrType(value.mediaType)
      if (!type) continue
      const types = searchTypesById.get(value.id) ?? new Set<string>()
      types.add(type)
      searchTypesById.set(value.id, types)
    }
    const items = rawResults.slice(0, 20).flatMap((value) => {
      if (!isSeerrSearchItemDto(value) || !positiveInteger(value.id)) return []
      const type = seerrType(value.mediaType)
      const title = nonEmptyString(value.title) ? value.title : value.name
      if (!type || !nonEmptyString(title)) return []
      const mediaInfo = isObject(value.mediaInfo) ? (value.mediaInfo as SeerrMediaInfoDto) : undefined
      const typedRequest = requestStatusByItem.get(itemKey(type, value.id))
      const untypedRequests = requestStatusById.get(value.id)
      const fallbackRequest =
        untypedRequests && searchTypesById.get(value.id)?.size === 1
          ? singleRequestStatus(untypedRequests)
          : undefined
      return [
        {
          id: value.id,
          type,
          title: title.trim().slice(0, 300),
          ...(nonEmptyString(value.overview) ? { overview: value.overview.trim().slice(0, 500) } : {}),
          availability: availability(mediaInfo?.status),
          requestStatus:
            typedRequest ??
            fallbackRequest ??
            (untypedRequests || requestPagesFor(requestsResponse) > 1 ? "unknown" : "not-requested"),
        },
      ]
    })

    return { state: "ready", items, hasMore: totalResults > 20 }
  }

  private async fetchJson(url: URL): Promise<unknown> {
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        headers: { accept: "application/json", "X-Api-Key": this.apiKey },
        signal: AbortSignal.timeout(8_000),
      })
    } catch {
      throw new Error("Seerr request failed")
    }
    if (!response.ok) throw new Error(`Seerr request failed (${response.status})`)
    try {
      const declaredLength = Number(response.headers.get("content-length"))
      if (Number.isFinite(declaredLength) && declaredLength > 1_048_576) {
        throw new Error("Seerr response exceeded its size limit")
      }
      const body = await readBoundedText(response, 1_048_576)
      return JSON.parse(body) as unknown
    } catch {
      throw new Error("Seerr returned an invalid response")
    }
  }
}

function requestPagesFor(value: SeerrUserRequestsDto): number {
  if (!isObject(value.pageInfo)) return 1
  return typeof value.pageInfo.pages === "number" && Number.isFinite(value.pageInfo.pages)
    ? value.pageInfo.pages
    : 1
}

function singleRequestStatus(statuses: SeerrRequestStatus[]): SeerrRequestStatus | undefined {
  const unique = [...new Set(statuses)]
  return unique.length === 1 ? unique[0] : "unknown"
}

async function readBoundedText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error("Seerr response body was empty")
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    total += chunk.value.byteLength
    if (total > limit) {
      await reader.cancel()
      throw new Error("Seerr response exceeded its size limit")
    }
    chunks.push(chunk.value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

function isSeerrSearchDto(value: unknown): value is SeerrSearchDto {
  return isObject(value)
}

function isSeerrUserRequestsDto(value: unknown): value is SeerrUserRequestsDto {
  return isObject(value)
}

function isSeerrRequestDto(value: unknown): value is SeerrRequestDto {
  return isObject(value)
}

function isSeerrSearchItemDto(value: unknown): value is SeerrSearchItemDto {
  return isObject(value)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function seerrType(value: unknown): "movie" | "series" | null {
  if (value === "movie") return "movie"
  if (value === "tv") return "series"
  return null
}

function itemKey(type: "movie" | "series", id: number): string {
  return `${type}:${id}`
}

function availability(value: unknown): SeerrAvailability {
  switch (value) {
    case 2:
      return "pending"
    case 3:
      return "processing"
    case 4:
      return "partially-available"
    case 5:
      return "available"
    case 6:
      return "deleted"
    default:
      return "unknown"
  }
}

function requestStatus(value: unknown): SeerrRequestStatus {
  switch (value) {
    case 1:
      return "pending-approval"
    case 2:
      return "approved"
    case 3:
      return "declined"
    default:
      return "unknown"
  }
}
