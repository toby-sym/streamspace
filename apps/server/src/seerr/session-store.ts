import { eq } from "drizzle-orm"
import { decryptSecret, encryptSecret } from "../crypto.js"
import type { Database } from "../db/index.js"
import { seerrProfileSessions } from "../db/schema.js"
import type { SeerrProfileSessionGrant, SeerrProfileSessionResolver } from "./session-client.js"

export interface SeerrProfileSessionInput extends SeerrProfileSessionGrant {
  expiresAt: Date
}

export interface SeerrProfileSessionStoreOptions {
  /** Opt in only from a future, explicitly authorized server composition. */
  enabled?: boolean
  now?: () => Date
}

const PROFILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SEERR_USER_ID = /^[A-Za-z0-9_-]{1,128}$/
const SESSION_COOKIE = /^[\x20-\x7e]{1,8192}$/

/**
 * Durable, server-only Seerr session storage. It does not authenticate with
 * Seerr or expose a route; a future link flow must provide a verified user's
 * session after the Streamspace profile ownership guard has passed.
 */
export class SeerrProfileSessionStore {
  private readonly enabled: boolean
  private readonly now: () => Date

  constructor(
    private readonly db: Database,
    private readonly key: Buffer,
    options: SeerrProfileSessionStoreOptions = {},
  ) {
    if (key.byteLength !== 32) throw new Error("Seerr session store requires a 32-byte encryption key")
    this.enabled = options.enabled ?? false
    this.now = options.now ?? (() => new Date())
  }

  /** Creates the resolver expected by the read client. Default-off resolvers expose no unlink action. */
  createResolver(): SeerrProfileSessionResolver {
    const resolver = (profileId: string) => this.resolveProfile(profileId)
    return this.enabled
      ? Object.assign(resolver, { unlinkProfile: (profileId: string) => this.unlinkProfile(profileId) })
      : resolver
  }

  /** Internal-only persistence hook. No HTTP endpoint calls this method. */
  async linkProfile(profileId: string, session: SeerrProfileSessionInput): Promise<void> {
    if (!this.enabled) throw new Error("Seerr session store is disabled")
    if (
      !PROFILE_ID.test(profileId) ||
      !SEERR_USER_ID.test(session.userId) ||
      !SESSION_COOKIE.test(session.sessionCookie) ||
      !(session.expiresAt instanceof Date) ||
      !Number.isFinite(session.expiresAt.getTime()) ||
      session.expiresAt.getTime() <= this.now().getTime()
    ) {
      throw new Error("Invalid Seerr profile session")
    }

    const encrypted = encryptSecret(session.sessionCookie, this.key)
    await this.db
      .insert(seerrProfileSessions)
      .values({
        profileId,
        seerrUserId: session.userId,
        sessionCookieEncrypted: encrypted,
        expiresAt: session.expiresAt,
        updatedAt: this.now(),
      })
      .onConflictDoUpdate({
        target: seerrProfileSessions.profileId,
        set: {
          seerrUserId: session.userId,
          sessionCookieEncrypted: encrypted,
          expiresAt: session.expiresAt,
          updatedAt: this.now(),
        },
      })
  }

  /** Expired mappings remain stored for an explicit relink/unlink state, but cannot be used. */
  private async resolveProfile(profileId: string): Promise<SeerrProfileSessionGrant | null> {
    if (!this.enabled || !PROFILE_ID.test(profileId)) return null
    const [row] = await this.db
      .select()
      .from(seerrProfileSessions)
      .where(eq(seerrProfileSessions.profileId, profileId))
      .limit(1)
    if (!row) return null
    let sessionCookie: string
    try {
      sessionCookie = decryptSecret(row.sessionCookieEncrypted, this.key)
    } catch {
      throw new Error("Seerr session store unavailable")
    }
    return { userId: row.seerrUserId, sessionCookie, expiresAt: row.expiresAt }
  }

  async unlinkProfile(profileId: string): Promise<void> {
    if (!this.enabled) throw new Error("Seerr session store is disabled")
    if (!PROFILE_ID.test(profileId)) return
    await this.db.delete(seerrProfileSessions).where(eq(seerrProfileSessions.profileId, profileId))
  }
}
