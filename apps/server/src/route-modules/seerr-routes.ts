import { Type } from "@sinclair/typebox"
import type { FastifyInstance } from "fastify"
import type { RouteContext } from "./context.js"
import { canAccessProfile, requireUser } from "./helpers.js"

/** Register only when a server-side Seerr client is explicitly supplied. */
export function registerSeerrRoutes(app: FastifyInstance, context: RouteContext) {
  const client = context.seerr
  if (!client) return

  app.get(
    "/v1/profiles/:profileId/seerr/search",
    {
      schema: {
        params: Type.Object({ profileId: Type.String({ format: "uuid" }) }),
        querystring: Type.Object(
          { q: Type.String({ minLength: 1, maxLength: 100 }) },
          { additionalProperties: false },
        ),
      },
    },
    async (request, reply) => {
      const user = await requireUser(request, reply, context.auth)
      if (!user) return
      const { profileId } = request.params as { profileId: string }
      const { q } = request.query as { q: string }
      if (!(await canAccessProfile(context.db, user.id, profileId))) return reply.forbidden()
      try {
        const result = await client.searchForProfile(profileId, q)
        return result ?? { state: "profile-unlinked" as const }
      } catch {
        // Never forward Seerr diagnostics or API-key-bearing request details.
        return reply.badGateway("Seerr search is unavailable")
      }
    },
  )
}
