import { Type } from "@sinclair/typebox"
import type { FastifyInstance } from "fastify"
import type { RouteContext } from "./context.js"
import { canAccessProfile, requireUser } from "./helpers.js"

/** Register only when an explicitly enabled, profile-scoped adapter is supplied. */
export function registerJellyfinRoutes(app: FastifyInstance, context: RouteContext) {
  const adapter = context.jellyfin
  if (!adapter) return

  app.get(
    "/v1/profiles/:profileId/jellyfin/library",
    { schema: { params: Type.Object({ profileId: Type.String({ format: "uuid" }) }) } },
    async (request, reply) => {
      const user = await requireUser(request, reply, context.auth)
      if (!user) return
      const { profileId } = request.params as { profileId: string }
      if (!(await canAccessProfile(context.db, user.id, profileId))) return reply.forbidden()
      try {
        const items = await adapter.listMovies(profileId)
        return items === null
          ? { state: "profile-unlinked" as const, items: [] }
          : { state: "ready" as const, items }
      } catch {
        // Do not forward upstream URLs or any credential-bearing diagnostics.
        return reply.badGateway("Jellyfin library is unavailable")
      }
    },
  )
}
