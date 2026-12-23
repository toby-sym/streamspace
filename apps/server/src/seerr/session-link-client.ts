import { parseSeerrUrl } from "./url.js"
import type { SeerrProfileSessionInput } from "./session-store.js"

export type SeerrSessionLinkResult =
  | { state: "linked" }
  | { state: "invalid-credentials" }
  | { state: "not-authorized" }
  | { state: "session-unavailable" }

export interface SeerrProfileSessionWriter {
  linkProfile(profileId: string, session: SeerrProfileSessionInput): Promise<void>
}

export type SeerrSessionLinkFetch = typeof fetch

const MAX_RESPONSE_BYTES = 1_048_576
const MAX_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
const FALLBACK_SESSION_TTL_MS = 8 * 60 * 60 * 1000
const PERMISSION_ADMIN = 2

/** Exchanges a profile's Seerr login for a server-stored, encrypted session. */
export class SeerrSessionLinkClient {
  private readonly baseUrl: URL

  constructor(
    baseUrl: string,
    private readonly writer: SeerrProfileSessionWriter,
    private readonly fetchImpl: SeerrSessionLinkFetch = fetch,
    private readonly now: () => Date = () => new Date(),
    allowPrivateComposeHttp = false,
  ) {
    this.baseUrl = parseSeerrUrl(baseUrl, allowPrivateComposeHttp)
    this.baseUrl.pathname = `${this.baseUrl.pathname.replace(/\/$/, "")}/`
    this.baseUrl.search = ""
    this.baseUrl.hash = ""
  }

  async linkProfile(profileId: string, email: string, password: string): Promise<SeerrSessionLinkResult> {
    if (!email.trim() || email.length > 320 || !password || password.length > 512) {
      return { state: "invalid-credentials" }
    }
    const loginUrl = new URL("api/v1/auth/local", this.baseUrl)
    let response: Response
    try {
      response = await this.fetchImpl(loginUrl, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
      })
    } catch {
      return { state: "session-unavailable" }
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined)
      return { state: "invalid-credentials" }
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return { state: "session-unavailable" }
    }

    const sessionCookie = extractSessionCookie(response.headers)
    const expiresAt = sessionExpiry(response.headers, this.now())
    await response.body?.cancel().catch(() => undefined)
    if (!sessionCookie || !expiresAt) return { state: "session-unavailable" }

    let identity: Record<string, unknown>
    try {
      const identityResponse = await this.fetchImpl(new URL("api/v1/auth/me", this.baseUrl), {
        method: "GET",
        headers: { accept: "application/json", cookie: sessionCookie },
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
      })
      if (!identityResponse.ok || identityResponse.status === 401) {
        await identityResponse.body?.cancel().catch(() => undefined)
        return { state: "session-unavailable" }
      }
      identity = await readObject(identityResponse)
    } catch {
      return { state: "session-unavailable" }
    }

    const userId = typeof identity.id === "string"
      ? identity.id
      : typeof identity.id === "number" && Number.isSafeInteger(identity.id)
        ? String(identity.id)
        : ""
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) return { state: "session-unavailable" }
    if (
      typeof identity.permissions !== "number" ||
      !Number.isSafeInteger(identity.permissions) ||
      identity.permissions < 0 ||
      (identity.permissions & PERMISSION_ADMIN) !== 0
    ) {
      return { state: "not-authorized" }
    }

    try {
      await this.writer.linkProfile(profileId, { userId, sessionCookie, expiresAt })
    } catch {
      return { state: "session-unavailable" }
    }
    return { state: "linked" }
  }
}

function extractSessionCookie(headers: Headers): string | null {
  const candidates = typeof headers.getSetCookie === "function"
    ? headers.getSetCookie()
    : [headers.get("set-cookie") ?? ""]
  for (const candidate of candidates) {
    const match = /(?:^|[,;]\s*)connect\.sid=([^;,\s]+)/i.exec(candidate)
    if (match?.[1] && /^[\x21-\x3a\x3c-\x7e]{1,4096}$/.test(match[1])) {
      return `connect.sid=${match[1]}`
    }
  }
  return null
}

function sessionExpiry(headers: Headers, now: Date): Date | null {
  const candidates = typeof headers.getSetCookie === "function"
    ? headers.getSetCookie()
    : [headers.get("set-cookie") ?? ""]
  const cookie = candidates.find((candidate) => /(?:^|[,;]\s*)connect\.sid=/i.test(candidate))
  if (!cookie) return null
  const maxAge = /(?:^|;)\s*max-age=(\d+)/i.exec(cookie)
  const expires = /(?:^|;)\s*expires=([^;]+)/i.exec(cookie)
  const providerExpiry = maxAge
    ? now.getTime() + Number(maxAge[1]) * 1000
    : expires ? Date.parse(expires[1] ?? "") : now.getTime() + FALLBACK_SESSION_TTL_MS
  if (!Number.isFinite(providerExpiry) || providerExpiry <= now.getTime()) return null
  return new Date(Math.min(providerExpiry, now.getTime() + MAX_SESSION_TTL_MS))
}

async function readObject(response: Response): Promise<Record<string, unknown>> {
  const declaredLength = Number(response.headers.get("content-length"))
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel()
    throw new Error("Seerr identity response is too large")
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error("Seerr identity response is empty")
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    total += chunk.value.byteLength
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel()
      throw new Error("Seerr identity response is too large")
    }
    chunks.push(chunk.value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Seerr identity response is invalid")
  }
  return parsed as Record<string, unknown>
}
