import { isIP } from "node:net"
import Fastify from "fastify"
import { afterEach, describe, expect, it } from "vitest"
import type { RouteContext } from "./route-modules/context.js"
import { privateIngressOptionsFromEnv, startPrivateIngress } from "./private-ingress.js"

const listeners: Array<Awaited<ReturnType<typeof startPrivateIngress>>> = []

afterEach(async () => {
  for (const app of listeners.splice(0)) await app?.close()
})

describe("private ingress composition", () => {
  it("does not create a listener unless both explicit bind values are supplied", async () => {
    let registered = false
    const app = await startPrivateIngress({}, {} as RouteContext, () => {
      registered = true
    })
    expect(app).toBeNull()
    expect(registered).toBe(false)
    expect(privateIngressOptionsFromEnv({})).toBeNull()
  })

  it("requires an IP literal and a valid port instead of resolving a hostname", () => {
    expect(() =>
      privateIngressOptionsFromEnv({
        STREAMSPACE_PRIVATE_INGRESS_HOST: "localhost",
        STREAMSPACE_PRIVATE_INGRESS_PORT: "3001",
      }),
    ).toThrow("IP literal")
    expect(() =>
      privateIngressOptionsFromEnv({
        STREAMSPACE_PRIVATE_INGRESS_HOST: "127.0.0.1",
      }),
    ).toThrow("both an explicit IP host and port")
    expect(
      privateIngressOptionsFromEnv({
        STREAMSPACE_PRIVATE_INGRESS_HOST: "127.0.0.1",
        STREAMSPACE_PRIVATE_INGRESS_PORT: "0",
      }),
    ).toEqual({ host: "127.0.0.1", port: 0 })
  })

  it("serves a separate loopback route table and ignores forwarded trust headers", async () => {
    const privateApp = await startPrivateIngress(
      {
        STREAMSPACE_PRIVATE_INGRESS_HOST: "127.0.0.1",
        STREAMSPACE_PRIVATE_INGRESS_PORT: "0",
      },
      {} as RouteContext,
      (app) => {
        app.get("/private-probe", async (request) => ({
          ip: request.ip,
          protocol: request.protocol,
        }))
      },
    )
    if (!privateApp) throw new Error("Explicit private listener did not start")
    listeners.push(privateApp)
    const address = privateApp.server.address()
    if (!address || typeof address === "string") throw new Error("Private listener did not bind TCP")
    expect(isIP("127.0.0.1")).toBe(4)

    const response = await fetch("http://127.0.0.1:" + address.port + "/private-probe", {
      headers: {
        host: "streamspace.example.invalid",
        "x-forwarded-for": "198.51.100.9",
        "x-forwarded-proto": "https",
      },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("private, no-store")
    expect(await response.json()).toEqual({ ip: "127.0.0.1", protocol: "http" })

    const publicApp = Fastify({ logger: false, trustProxy: false })
    await publicApp.listen({ host: "127.0.0.1", port: 0 })
    listeners.push(publicApp)
    const publicAddress = publicApp.server.address()
    if (!publicAddress || typeof publicAddress === "string") throw new Error("Public test listener did not bind TCP")
    const publicResponse = await fetch("http://127.0.0.1:" + publicAddress.port + "/private-probe")
    expect(publicResponse.status).toBe(404)
  })
})
