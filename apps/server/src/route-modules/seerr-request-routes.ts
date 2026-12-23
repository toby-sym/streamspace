import { Type } from "@sinclair/typebox"
import type { FastifyInstance } from "fastify"
import type { RouteContext } from "./context.js"
import { canAccessProfile, requireUser } from "./helpers.js"

/** Register only when an explicitly enabled server-side request boundary is injected. */
export function registerSeerrRequestRoutes(app: FastifyInstance, context: RouteContext) {
  const boundary = context.seerrRequest
  if (!boundary) return

  app.post(
    "/v1/profiles/:profileId/seerr/requests",
    {
      schema: {
        params: Type.Object({ profileId: Type.String({ format: "uuid" }) }),
        body: Type.Object({
          mediaId: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
          mediaType: Type.Union([Type.Literal("movie"), Type.Literal("tv")]),
          seasons: Type.Optional(Type.Array(Type.Integer({ minimum: 1, maximum: 999 }), {
            minItems: 1,
            maxItems: 100,
            uniqueItems: true,
          })),
        }, { additionalProperties: false }),
      },
    },
    async (request, reply) => {
      const user = await requireUser(request, reply, context.auth)
      if (!user) return
      const { profileId } = request.params as { profileId: string }
      if (!(await canAccessProfile(context.db, user.id, profileId))) return reply.forbidden()
      const body = request.body as { mediaId: number; mediaType: "movie" | "tv"; seasons?: number[] }
      const result = await boundary.submit(profileId, {
        kind: body.mediaType === "movie" ? "movie" : "series",
        mediaId: body.mediaId,
        ...(body.seasons ? { seasons: body.seasons } : {}),
      })
      return result
    },
  )
}
