import { parseSeerrUrl } from "./url.js"
import type { SeerrAvailability, SeerrRequestStatus } from "./client.js"
import type { SeerrProfileSearch } from "./client.js"

/** A minimal, allowlisted view of one user's own Seerr requests. */
export interface SeerrOwnRequest {
  type: "movie" | "series" | "unknown"
  title?: string
  availability: SeerrAvailability
  requestStatus: SeerrRequestStatus
}

export type SeerrConnectionState =
  | "profile-unlinked"
  | "session-expired"
  | "session-unavailable"
  | "profile-session-mismatch"
  | "no-request-permission"
  | "ready-for-read"

export interface SeerrConnectionReadiness {
  state: SeerrConnectionState
  canUnlink: boolean
}

export type SeerrSessionReadResult =
  | { state: "ready-for-read"; requests: SeerrOwnRequest[]; hasMore: boolean }
  | { state: "no-request-permission"; requests: [] }
  | { state: "profile-unlinked"; requests: [] }
  | { state: "session-expired"; requests: [] }
  | { state: "session-unavailable"; requests: [] }
  | { state: "profile-session-mismatch"; requests: [] }

/** Resolved server-side only; never accepted from a browser request. */
export interface SeerrProfileSessionGrant {
  userId: string
  sessionCookie: string
  /** Stored grant expiry; expired sessions fail before any upstream request. */
  expiresAt?: Date
}

/**
 * A server-owned per-profile session resolver. A durable implementation may
 * attach unlinkProfile to revoke one profile's mapping. No default store is
 * constructed by normal app startup.
 */
export type SeerrProfileSessionResolver = ((
  profileId: string,
) => Promise<SeerrProfileSessionGrant | null>) & {
  unlinkProfile?: (profileId: string) => Promise<void>
}
export type SeerrSessionFetch = typeof fetch

type CheckedSession =
  | { state: "ready-for-read" | "no-request-permission"; grant: SeerrProfileSessionGrant }
  | {
      state: "profile-unlinked" | "session-expired" | "session-unavailable" | "profile-session-mismatch"
      grant: null
    }

const PERMISSION_ADMIN = 2
const PERMISSION_REQUEST = 32
const PERMISSION_REQUEST_MOVIE = 262_144
const PERMISSION_REQUEST_TV = 524_288

/**
 * Read-only Seerr request access using a pre-existing per-user session.
 * This class has no storage, refresh, or login behavior. Callers inject the
 * resolver; normal app startup does not construct or register it.
 */
export class SeerrSessionReadClient {
  private readonly baseUrl: URL

  constructor(
    baseUrl: string,
    private readonly sessionForProfile: SeerrProfileSessionResolver,
    private readonly fetchImpl: SeerrSessionFetch = fetch,
    allowPrivateComposeHttp = false,
  ) {
    this.baseUrl = parseSeerrUrl(baseUrl, allowPrivateComposeHttp)
    this.baseUrl.pathname = `${this.baseUrl.pathname.replace(/\/$/, "")}/`
    this.baseUrl.search = ""
    this.baseUrl.hash = ""
  }

  async getReadiness(profileId: string): Promise<SeerrConnectionReadiness> {
    const checked = await this.checkedSession(profileId)
    return {
      state: checked.state,
      canUnlink: checked.state !== "profile-unlinked" &&
        typeof this.sessionForProfile.unlinkProfile === "function",
    }
  }

  /** Returns false if the injected mapping store does not support revocation. */
  async unlinkProfile(profileId: string): Promise<boolean> {
    if (!this.sessionForProfile.unlinkProfile) return false
    await this.sessionForProfile.unlinkProfile(profileId)
    return true
  }

  async listOwnRequests(profileId: string): Promise<SeerrSessionReadResult> {
    const checked = await this.checkedSession(profileId)
    if (checked.state !== "ready-for-read") {
      return { state: checked.state, requests: [] }
    }

    // Seerr's request-list response includes IDs/status but may omit title
    // metadata. Keep enrichment bounded and use the same mapped user session.
    const requestUrl = new URL("api/v1/request", this.baseUrl)
    requestUrl.searchParams.set("take", "20")
    requestUrl.searchParams.set("skip", "0")
    requestUrl.searchParams.set("filter", "all")
    const response = await this.fetchJson(requestUrl, checked.grant.sessionCookie)
    if (response.status === 401) return { state: "session-expired", requests: [] }
    if (response.status === 403) return { state: "no-request-permission", requests: [] }
    if (!isObject(response.body) || !Array.isArray(response.body.results)) {
      throw new Error("Seerr returned an invalid requests response")
    }

    const requestRows = response.body.results.slice(0, 20)
    const resolvedRequests = await Promise.all(requestRows.map(async (value): Promise<SeerrOwnRequest | null> => {
      if (!isObject(value)) return null
      const media = isObject(value.media) ? value.media : {}
      const type = seerrType(value.type) ?? seerrType(media.mediaType) ?? "unknown"
      let title = nonEmptyString(media.title)
        ? media.title
        : nonEmptyString(media.name)
          ? media.name
          : undefined
      const mediaId = media.tmdbId
      if (!title && type !== "unknown" && positiveInteger(mediaId)) {
        try {
          const details = await this.fetchJson(
            new URL(`api/v1/${type === "movie" ? "movie" : "tv"}/${mediaId}`, this.baseUrl),
            checked.grant.sessionCookie,
          )
          if (details.status === 200 && isObject(details.body)) {
            const candidate = type === "movie" ? details.body.title : details.body.name
            if (nonEmptyString(candidate)) title = candidate
          }
        } catch {
          // Keep the status entry usable if Seerr's title metadata is temporarily unavailable.
        }
      }
      return {
        type,
        ...(title ? { title: title.trim().slice(0, 300) } : {}),
        availability: availability(media.status),
        requestStatus: requestStatus(value.status),
      }
    }))
    const requests = resolvedRequests.filter((value): value is SeerrOwnRequest => value !== null)
    const pageInfo = isObject(response.body.pageInfo) ? response.body.pageInfo : undefined
    const pages = pageInfo && typeof pageInfo.pages === "number" && Number.isFinite(pageInfo.pages)
      ? pageInfo.pages
      : 1
    return {
      state: "ready-for-read",
      requests,
      hasMore: pages > 1 || response.body.results.length > 20,
    }
  }

  /** Search and request status through this profile's own Seerr session. */
  async searchForProfile(
    profileId: string,
    query: string,
  ): Promise<SeerrProfileSearch | { state: Exclude<SeerrConnectionState, "ready-for-read"> }> {
    const normalizedQuery = query.trim()
    if (!normalizedQuery || normalizedQuery.length > 100) {
      throw new Error("Seerr search query must be between 1 and 100 characters")
    }
    const checked = await this.checkedSession(profileId)
    if (checked.state !== "ready-for-read") return { state: checked.state }

    const searchUrl = new URL("api/v1/search", this.baseUrl)
    searchUrl.searchParams.set("query", normalizedQuery)
    searchUrl.searchParams.set("page", "1")
    // Seerr validates the raw query string before URL decoding and rejects '+'.
    // Encode spaces as %20 so ordinary multi-word title searches are accepted.
    searchUrl.search = searchUrl.search.replace(/\+/g, "%20")
    const requestsUrl = new URL("api/v1/request", this.baseUrl)
    requestsUrl.searchParams.set("take", "100")
    requestsUrl.searchParams.set("skip", "0")
    requestsUrl.searchParams.set("filter", "all")
    const [searchResponse, requestsResponse] = await Promise.all([
      this.fetchJson(searchUrl, checked.grant.sessionCookie),
      this.fetchJson(requestsUrl, checked.grant.sessionCookie),
    ])
    if (searchResponse.status === 401 || requestsResponse.status === 401) return { state: "session-expired" }
    if (searchResponse.status === 403 || requestsResponse.status === 403) return { state: "no-request-permission" }
    if (requestsResponse.status === 401) return { state: "session-expired" }
    const searchBody = searchResponse.body
    const requestBody = requestsResponse.body
    if (!isObject(searchBody) || !Array.isArray(searchBody.results) || !isObject(requestBody) || !Array.isArray(requestBody.results)) {
      throw new Error("Seerr returned an invalid search response")
    }

    const rawResults = searchBody.results
    const statuses = new Map<string, SeerrRequestStatus[]>()
    for (const value of requestBody.results) {
      if (!isObject(value) || !isObject(value.media)) continue
      const id = value.media.tmdbId
      const type = seerrType(value.type) ?? seerrType(value.media.mediaType)
      if (!positiveInteger(id)) continue
      const key = type ? `${type}:${id}` : `unknown:${id}`
      statuses.set(key, [...(statuses.get(key) ?? []), requestStatus(value.status)])
    }
    const pageInfo = isObject(requestBody.pageInfo) ? requestBody.pageInfo : undefined
    const requestPages = pageInfo && typeof pageInfo.pages === "number" && Number.isFinite(pageInfo.pages)
      ? pageInfo.pages
      : 1
    const totalResults = typeof searchBody.totalResults === "number" && Number.isFinite(searchBody.totalResults)
      ? Math.max(0, searchBody.totalResults)
      : rawResults.length
    const items = rawResults.slice(0, 20).flatMap((value) => {
      if (!isObject(value) || !positiveInteger(value.id)) return []
      const type = seerrType(value.mediaType)
      const title = nonEmptyString(value.title) ? value.title : value.name
      if (!type || !nonEmptyString(title)) return []
      const mediaInfo = isObject(value.mediaInfo) ? value.mediaInfo : undefined
      const candidates = statuses.get(`${type}:${value.id}`) ?? statuses.get(`unknown:${value.id}`)
      const uniqueStatuses = candidates ? [...new Set(candidates)] : []
      const requestState = uniqueStatuses.length === 1
        ? uniqueStatuses[0] ?? "unknown"
        : uniqueStatuses.length > 1 || requestPages > 1 ? "unknown" as const : "not-requested" as const
      return [{
        id: value.id,
        type,
        title: title.trim().slice(0, 300),
        ...(nonEmptyString(value.overview) ? { overview: value.overview.trim().slice(0, 500) } : {}),
        availability: availability(mediaInfo?.status),
        requestStatus: requestState,
      }]
    })
    return { state: "ready", items, hasMore: totalResults > 20 }
  }

  private async checkedSession(profileId: string): Promise<CheckedSession> {
    let grant: SeerrProfileSessionGrant | null
    try {
      grant = await this.sessionForProfile(profileId)
    } catch {
      throw new Error("Seerr session lookup failed")
    }
    if (!grant) return { state: "profile-unlinked", grant: null }
    if (grant.expiresAt !== undefined) {
      const expiresAt = grant.expiresAt instanceof Date ? grant.expiresAt.getTime() : Number.NaN
      if (!Number.isFinite(expiresAt)) return { state: "session-unavailable", grant: null }
      if (expiresAt <= Date.now()) return { state: "session-expired", grant: null }
    }
    if (
      typeof grant.userId !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(grant.userId) ||
      typeof grant.sessionCookie !== "string" ||
      grant.sessionCookie.length > 8192 ||
      !/^[\x20-\x7e]+$/.test(grant.sessionCookie)
    ) {
      return { state: "session-unavailable", grant: null }
    }

    const identity = await this.fetchJson(new URL("api/v1/auth/me", this.baseUrl), grant.sessionCookie)
    if (identity.status === 401) return { state: "session-expired", grant: null }
    if (identity.status === 403) return { state: "session-unavailable", grant: null }
    const identityUserId = isObject(identity.body)
      ? typeof identity.body.id === "string"
        ? identity.body.id
        : typeof identity.body.id === "number" && Number.isSafeInteger(identity.body.id)
          ? String(identity.body.id)
          : undefined
      : undefined
    if (identityUserId !== grant.userId) return { state: "profile-session-mismatch", grant: null }
    const permissions = isObject(identity.body) ? identity.body.permissions : undefined
    if (typeof permissions !== "number" || !Number.isSafeInteger(permissions) || permissions < 0) {
      return { state: "session-unavailable", grant: null }
    }
    const canRequest =
      (permissions & PERMISSION_ADMIN) === 0 &&
      (permissions & (PERMISSION_REQUEST | PERMISSION_REQUEST_MOVIE | PERMISSION_REQUEST_TV)) !== 0
    return { state: canRequest ? "ready-for-read" : "no-request-permission", grant }
  }

  private async fetchJson(url: URL, sessionCookie: string): Promise<{ status: number; body?: unknown }> {
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        headers: { accept: "application/json", cookie: sessionCookie },
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
      })
    } catch {
      throw new Error("Seerr session request failed")
    }
    if (response.status === 401 || response.status === 403) return { status: response.status }
    if (!response.ok) throw new Error("Seerr session request failed")
    try {
      const declaredLength = Number(response.headers.get("content-length"))
      if (Number.isFinite(declaredLength) && declaredLength > 1_048_576) {
        throw new Error("response size")
      }
      const text = await readBoundedText(response, 1_048_576)
      return { status: response.status, body: JSON.parse(text) as unknown }
    } catch {
      throw new Error("Seerr returned an invalid response")
    }
  }
}

async function readBoundedText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error("empty")
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    total += chunk.value.byteLength
    if (total > limit) {
      await reader.cancel()
      throw new Error("size")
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

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function seerrType(value: unknown): "movie" | "series" | null {
  if (value === "movie") return "movie"
  if (value === "tv") return "series"
  return null
}

function requestStatus(value: unknown): SeerrRequestStatus {
  switch (value) {
    case 1: return "pending-approval"
    case 2: return "approved"
    case 3: return "declined"
    default: return "unknown"
  }
}

function availability(value: unknown): SeerrAvailability {
  switch (value) {
    case 2: return "pending"
    case 3: return "processing"
    case 4: return "partially-available"
    case 5: return "available"
    case 6: return "deleted"
    default: return "unknown"
  }
}
