import { parseSeerrUrl } from "./url.js"

export type SeerrRequestKind = "movie" | "series"
export type SeerrRequestBoundaryResult =
  | { state: "disabled" }
  | { state: "profile-unlinked" }
  | { state: "session-unavailable" }
  | { state: "profile-session-mismatch" }
  | { state: "not-authorized" }
  | { state: "submitted" }
  | { state: "provider-rejected" }
  | { state: "duplicate" }
  | { state: "outcome-unknown" }

export interface SeerrRequestInput {
  kind: SeerrRequestKind
  mediaId: number
  /** Required for series; seasons are never inferred or broadened. */
  seasons?: number[]
}

export interface SeerrRequestProfileSession {
  userId: string
  sessionCookie: string
}

export type SeerrRequestSessionResolver = (
  profileId: string,
) => Promise<SeerrRequestProfileSession | null>
export type SeerrRequestFetch = typeof fetch

const PERMISSION_ADMIN = 2
const PERMISSION_REQUEST = 32
const PERMISSION_REQUEST_MOVIE = 262_144
const PERMISSION_REQUEST_TV = 524_288

/**
 * A server-side, default-off boundary for a future per-profile Seerr request.
 * It uses a mapped user's own Seerr session, never an API key or admin fallback.
 * Normal Streamspace startup does not construct or register this class.
 */
export class SeerrSessionRequestBoundary {
  private readonly baseUrl: URL

  constructor(
    baseUrl: string,
    private readonly sessionForProfile: SeerrRequestSessionResolver,
    private readonly enabled = false,
    private readonly fetchImpl: SeerrRequestFetch = fetch,
    allowPrivateComposeHttp = false,
  ) {
    this.baseUrl = parseSeerrUrl(baseUrl, allowPrivateComposeHttp)
    this.baseUrl.pathname = `${this.baseUrl.pathname.replace(/\/$/, "")}/`
    this.baseUrl.search = ""
    this.baseUrl.hash = ""
  }

  async submit(profileId: string, input: SeerrRequestInput): Promise<SeerrRequestBoundaryResult> {
    if (!this.enabled) return { state: "disabled" }
    if (!validRequest(input)) return { state: "not-authorized" }

    let grant: SeerrRequestProfileSession | null
    try {
      grant = await this.sessionForProfile(profileId)
    } catch {
      return { state: "session-unavailable" }
    }
    if (!grant) return { state: "profile-unlinked" }
    if (
      typeof grant.userId !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(grant.userId) ||
      typeof grant.sessionCookie !== "string" ||
      grant.sessionCookie.length < 1 ||
      grant.sessionCookie.length > 8192 ||
      !/^[\x20-\x7e]+$/.test(grant.sessionCookie)
    ) {
      return { state: "session-unavailable" }
    }

    const identity = await this.fetchJson(new URL("api/v1/auth/me", this.baseUrl), grant.sessionCookie, "GET")
    if (identity.state === "session-unavailable") return identity
    if (identity.state !== "ready") return { state: "session-unavailable" }
    const id = identity.body.id
    const upstreamId =
      typeof id === "string"
        ? id
        : typeof id === "number" && Number.isSafeInteger(id)
          ? String(id)
          : undefined
    if (upstreamId !== grant.userId) return { state: "profile-session-mismatch" }

    const permissions = identity.body.permissions
    if (
      typeof permissions !== "number" ||
      !Number.isSafeInteger(permissions) ||
      permissions < 0 ||
      (permissions & PERMISSION_ADMIN) !== 0
    ) {
      return { state: "not-authorized" }
    }
    const requiredPermission =
      input.kind === "movie" ? PERMISSION_REQUEST_MOVIE : PERMISSION_REQUEST_TV
    if ((permissions & (PERMISSION_REQUEST | requiredPermission)) === 0) {
      return { state: "not-authorized" }
    }

    const body = {
      mediaType: input.kind === "movie" ? "movie" : "tv",
      mediaId: input.mediaId,
      ...(input.kind === "series" ? { seasons: input.seasons } : {}),
    }
    const response = await this.fetchJson(new URL("api/v1/request", this.baseUrl), grant.sessionCookie, "POST", body)
    if (response.state === "outcome-unknown") return response
    if (response.state !== "ready") return { state: "session-unavailable" }
    if (response.status === 201) return { state: "submitted" }
    if (response.status === 409) return { state: "duplicate" }
    if (response.status === 202 || response.status === 400 || response.status === 403) {
      return { state: "provider-rejected" }
    }
    return { state: "session-unavailable" }
  }

  private async fetchJson(
    url: URL,
    sessionCookie: string,
    method: "GET" | "POST",
    body?: Record<string, unknown>,
  ): Promise<
    | { state: "ready"; status: number; body: Record<string, unknown> }
    | { state: "session-unavailable" }
    | { state: "outcome-unknown" }
  > {
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: {
          accept: "application/json",
          cookie: sessionCookie,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
      })
    } catch {
      // The only POST attempt may have reached Seerr before the connection failed.
      return method === "POST" ? { state: "outcome-unknown" } : { state: "session-unavailable" }
    }
    if (response.status === 401) return { state: "session-unavailable" }
    if (method === "POST" && [202, 400, 403, 409].includes(response.status)) {
      return { state: "ready", status: response.status, body: {} }
    }
    if (!response.ok) {
      return method === "POST"
        ? { state: "outcome-unknown" }
        : { state: "session-unavailable" }
    }
    if (method === "POST") return { state: "ready", status: response.status, body: {} }
    try {
      const declaredLength = Number(response.headers.get("content-length"))
      if (Number.isFinite(declaredLength) && declaredLength > 1_048_576) {
        return { state: "session-unavailable" }
      }
      const text = await readBoundedText(response, 1_048_576)
      const parsed: unknown = JSON.parse(text)
      if (!isObject(parsed)) return { state: "session-unavailable" }
      return { state: "ready", status: response.status, body: parsed }
    } catch {
      return { state: "session-unavailable" }
    }
  }
}

function validRequest(input: SeerrRequestInput): boolean {
  if (!input || !positiveInteger(input.mediaId)) return false
  if (input.kind === "movie") return input.seasons === undefined
  if (input.kind !== "series" || !Array.isArray(input.seasons)) return false
  return (
    input.seasons.length > 0 &&
    input.seasons.length <= 100 &&
    input.seasons.every(positiveInteger) &&
    new Set(input.seasons).size === input.seasons.length
  )
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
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
