import { Type } from "@sinclair/typebox"
import type { FastifyInstance } from "fastify"
import type { RouteContext } from "./context.js"
import { canAccessProfile, requireUser } from "./helpers.js"

/**
 * Register only when an experimental server-side session reader is injected.
 * No cookie or Seerr identity is accepted from the browser.
 */
export function registerSeerrSessionRoutes(app: FastifyInstance, context: RouteContext) {
  const client = context.seerrSessionRead
  if (!client) return

  app.get(
    "/v1/profiles/:profileId/seerr/requests",
    { schema: { params: Type.Object({ profileId: Type.String({ format: "uuid" }) }) } },
    async (request, reply) => {
      const user = await requireUser(request, reply, context.auth)
      if (!user) return
      const { profileId } = request.params as { profileId: string }
      if (!(await canAccessProfile(context.db, user.id, profileId))) return reply.forbidden()
      try {
        const result = await client.listOwnRequests(profileId)
        if (result.state === "profile-session-mismatch") {
          return { state: "session-unavailable" as const, requests: [] }
        }
        return result
      } catch {
        return reply.badGateway("Seerr request status is unavailable")
      }
    },
  )
}
