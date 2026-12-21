import { parseTrustedHttpUrl } from "../url-security.js"
import type { SeerrAvailability, SeerrRequestStatus } from "./client.js"

/** A minimal, allowlisted view of one user's own Seerr requests. */
export interface SeerrOwnRequest {
  type: "movie" | "series" | "unknown"
  title?: string
  availability: SeerrAvailability
  requestStatus: SeerrRequestStatus
}

export type SeerrSessionReadResult =
  | { state: "ready"; requests: SeerrOwnRequest[]; hasMore: boolean }
  | { state: "profile-unlinked"; requests: [] }
  | { state: "session-unavailable"; requests: [] }
  | { state: "profile-session-mismatch"; requests: [] }

/** Resolved server-side only; never accepted from a browser request. */
export interface SeerrProfileSessionGrant {
  userId: string
  sessionCookie: string
}

export type SeerrProfileSessionResolver = (
  profileId: string,
) => Promise<SeerrProfileSessionGrant | null>
export type SeerrSessionFetch = typeof fetch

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
  ) {
    this.baseUrl = parseTrustedHttpUrl(baseUrl, "Seerr URL")
    this.baseUrl.pathname = `${this.baseUrl.pathname.replace(/\/$/, "")}/`
    this.baseUrl.search = ""
    this.baseUrl.hash = ""
  }

  async listOwnRequests(profileId: string): Promise<SeerrSessionReadResult> {
    let grant: SeerrProfileSessionGrant | null
    try {
      grant = await this.sessionForProfile(profileId)
    } catch {
      throw new Error("Seerr session lookup failed")
    }
    if (!grant) return { state: "profile-unlinked", requests: [] }
    if (
      typeof grant.userId !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(grant.userId) ||
      typeof grant.sessionCookie !== "string" ||
      grant.sessionCookie.length > 8192 ||
      !/^[\x20-\x7e]+$/.test(grant.sessionCookie)
    ) {
      return { state: "session-unavailable", requests: [] }
    }

    const identity = await this.fetchJson(new URL("api/v1/auth/me", this.baseUrl), grant.sessionCookie)
    if (identity.status === 401 || identity.status === 403) {
      return { state: "session-unavailable", requests: [] }
    }
    const identityUserId = isObject(identity.body)
      ? typeof identity.body.id === "string"
        ? identity.body.id
        : typeof identity.body.id === "number" && Number.isSafeInteger(identity.body.id)
          ? String(identity.body.id)
          : undefined
      : undefined
    if (identityUserId !== grant.userId) {
      return { state: "profile-session-mismatch", requests: [] }
    }

    const requestUrl = new URL("api/v1/request", this.baseUrl)
    requestUrl.searchParams.set("take", "100")
    requestUrl.searchParams.set("skip", "0")
    requestUrl.searchParams.set("filter", "all")
    const response = await this.fetchJson(requestUrl, grant.sessionCookie)
    if (response.status === 401 || response.status === 403) {
      return { state: "session-unavailable", requests: [] }
    }
    if (!isObject(response.body) || !Array.isArray(response.body.results)) {
      throw new Error("Seerr returned an invalid requests response")
    }

    const requests = response.body.results
      .slice(0, 100)
      .flatMap((value): SeerrOwnRequest[] => {
        if (!isObject(value)) return []
        const media = isObject(value.media) ? value.media : {}
        const title = nonEmptyString(media.title)
          ? media.title
          : nonEmptyString(media.name)
            ? media.name
            : undefined
        const type = seerrType(value.type) ?? seerrType(media.mediaType) ?? "unknown"
        return [
          {
            type,
            ...(title ? { title: title.trim().slice(0, 300) } : {}),
            availability: availability(media.status),
            requestStatus: requestStatus(value.status),
          },
        ]
      })
    const pageInfo = isObject(response.body.pageInfo) ? response.body.pageInfo : undefined
    const pages = pageInfo && typeof pageInfo.pages === "number" && Number.isFinite(pageInfo.pages)
      ? pageInfo.pages
      : 1
    return {
      state: "ready",
      requests,
      hasMore: pages > 1 || response.body.results.length > 100,
    }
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
