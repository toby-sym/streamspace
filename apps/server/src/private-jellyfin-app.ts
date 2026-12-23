import { and, eq, gt } from "drizzle-orm"
import type { Config } from "./config.js"
import { createAuth } from "./auth.js"
import type { Database } from "./db/index.js"
import { sessions, users } from "./db/schema.js"
import { loadRuntimeAuthSettings } from "./instance-auth.js"
import { PrivateJellyfinPlaybackAdapter, registerPrivateJellyfinPlaybackRoutes } from "./jellyfin/private-playback.js"
import { privateIngressOptionsFromEnv, startPrivateIngress } from "./private-ingress.js"

/**
 * Start the separate, default-off Jellyfin playback listener. Its only routes
 * are the session/profile-guarded Jellyfin byte and progress routes. A private
 * HTTPS ingress must route the same-origin /private/jellyfin path to this
 * listener; the ordinary public web/API path never registers these routes.
 */
export async function buildPrivateJellyfinApp(
  config: Config,
  db: Database,
  env: NodeJS.ProcessEnv = process.env,
) {
  const listen = privateIngressOptionsFromEnv(env)
  if (!listen) return null
  if (listen.port === 0) throw new Error("Private ingress port must be a fixed non-zero port")
  if (!config.jellyfin) {
    throw new Error("Private Jellyfin ingress requires a valid server-side Jellyfin configuration")
  }

  const authSettings = await loadRuntimeAuthSettings(db, config)
  const existingUsers = db.select
    ? await db.select({ id: users.id }).from(users).limit(1)
    : [{ id: "unknown" }]
  const auth = createAuth(db, config, authSettings, { hasExistingUsers: existingUsers.length > 0 })
  const jellyfin = config.jellyfin
  const playback = new PrivateJellyfinPlaybackAdapter({
    jellyfinOrigin: jellyfin.url,
    libraryId: jellyfin.libraryId,
    grantForProfile: async (profileId) => jellyfin.profileGrants[profileId] ?? null,
    // The route separately verifies household ownership. This check confirms
    // the Better Auth session is still present, belongs to the same account,
    // and has a configured server-side grant for the requested profile.
    isAuthorizedSessionProfile: async (sessionId, userId, profileId) => {
      if (!jellyfin.profileGrants[profileId]) return false
      const [session] = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(
          eq(sessions.id, sessionId),
          eq(sessions.userId, userId),
          gt(sessions.expiresAt, new Date()),
        ))
        .limit(1)
      return Boolean(session)
    },
    allowPrivateComposeHttp: jellyfin.allowPrivateComposeHttp,
  })

  return startPrivateIngress(env, { auth, db, playback }, (privateApp, context) => {
    registerPrivateJellyfinPlaybackRoutes(privateApp, context)
  })
}
