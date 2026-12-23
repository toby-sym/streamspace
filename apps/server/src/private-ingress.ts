import { isIP } from "node:net"
import sensible from "@fastify/sensible"
import Fastify, { type FastifyInstance } from "fastify"
import type { RouteContext } from "./route-modules/context.js"

export interface PrivateIngressListenOptions {
  host: string
  port: number
}

export interface PrivateIngressServerOptions {
  /** Optional TLS only for isolated loopback tests; production TLS belongs at the private ingress. */
  https?: { key: Buffer; cert: Buffer }
}

export type PrivateIngressRouteRegistrar<TContext = RouteContext> = (
  app: FastifyInstance,
  context: TContext,
) => Promise<void> | void

/**
 * Read an explicit private-listener bind. Both values absent means no listener;
 * a hostname is rejected so the bind cannot silently resolve to an unexpected
 * interface. Network privacy still comes from the separate listener/network,
 * never from Host or forwarded headers.
 */
export function privateIngressOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): PrivateIngressListenOptions | null {
  const host = env.STREAMSPACE_PRIVATE_INGRESS_HOST?.trim() ?? ""
  const rawPort = env.STREAMSPACE_PRIVATE_INGRESS_PORT?.trim() ?? ""

  if (!host && !rawPort) return null
  if (!host || !rawPort) {
    throw new Error("Private ingress needs both an explicit IP host and port")
  }
  if (isIP(host) === 0) {
    throw new Error("Private ingress host must be an IP literal")
  }
  if (!/^(0|[1-9][0-9]*)$/.test(rawPort)) {
    throw new Error("Private ingress port must be an integer")
  }

  const port = Number(rawPort)
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error("Private ingress port must be between 0 and 65535")
  }

  return { host, port }
}

/**
 * Start a new Fastify instance for explicitly composed private-only routes.
 * It is separate from buildApp/registerRoutes, and forwarded headers are not
 * trusted by this listener. The normal server startup does not call this.
 */
export async function startPrivateIngress<TContext>(
  env: NodeJS.ProcessEnv,
  context: TContext,
  registerPrivateRoutes: PrivateIngressRouteRegistrar<TContext>,
  serverOptions: PrivateIngressServerOptions = {},
): Promise<FastifyInstance | null> {
  const listenOptions = privateIngressOptionsFromEnv(env)
  if (listenOptions === null) return null

  const app = Fastify({
    logger: false,
    trustProxy: false,
    ...(serverOptions.https ? { https: serverOptions.https } : {}),
  })
  await app.register(sensible)
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("cache-control", "private, no-store")
    reply.header("x-content-type-options", "nosniff")
    return payload
  })
  await registerPrivateRoutes(app, context)
  await app.listen(listenOptions)
  return app
}
