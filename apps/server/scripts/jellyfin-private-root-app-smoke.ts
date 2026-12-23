import { randomBytes, randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { extname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { request as httpRequest } from "node:http"
import { createServer as createHttpsServer, request as httpsRequest } from "node:https"
import { spawn } from "node:child_process"
import { createServer as createNetServer } from "node:net"
import type { AddressInfo } from "node:net"
import type { Database } from "../src/db/index.js"
import { accounts } from "../src/db/schema.js"
import type { Config } from "../src/config.js"
import { buildApp } from "../src/app.js"
import { buildPrivateJellyfinApp } from "../src/private-jellyfin-app.js"
import { canAccessProfile } from "../src/route-modules/helpers.js"
import { hashPassword } from "better-auth/crypto"

interface Grant {
  userId: string
  accessToken: string
}

/**
 * Exercise the real built root app and production server routes in a disposable
 * loopback HTTPS composition. Jellyfin playback uses distinct public/private
 * listeners; a Seerr-only run exercises the ordinary built app and API routes.
 */
export async function runPrivateRootAppSmoke(input: {
  db: Database
  databaseUrl: string
  profileOneId: string
  profileTwoId: string
  ownerId: string
  email: string
  onStage?: (stage: "building-root-app" | "root-app-listening" | "root-edge-ready" | "root-browser-smoke") => void
  /** Disposable Docker-service bridge; omitted by normal startup and other smoke modes. */
  seerrFetch?: typeof fetch
  jellyfin?: {
    origin: string
    libraryId: string
    profileOneGrant: Grant
    profileTwoGrant: Grant
    itemId: string
  }
  seerr?: {
    url: string
    allowPrivateComposeHttp?: boolean
    profileOne: { email: string; password: string }
    profileTwo: { email: string; password: string }
    browserFixtureMediaId?: number
    /** The request was submitted in the first disposable phase and imported before this UI pass. */
    expectExisting?: boolean
  }
}): Promise<void> {
  const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url))
  const webDirectory = resolve(join(repositoryRoot, "apps/web/dist"))
  const indexPath = join(webDirectory, "index.html")
  await stat(indexPath).catch(() => {
    throw new Error("The normal production web build is missing apps/web/dist/index.html")
  })

  const password = randomBytes(24).toString("base64url")
  await input.db.insert(accounts).values({
    id: randomUUID(),
    accountId: input.ownerId,
    providerId: "credential",
    userId: input.ownerId,
    password: await hashPassword(password),
  })

  const directory = await mkdtemp(join(process.env.RUNNER_TEMP ?? "/tmp", "streamspace-root-app-"))
  const keyPath = join(directory, "key.pem")
  const certPath = join(directory, "cert.pem")
  await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"])
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)])
  const privateEdgePort = await reservePort()
  const publicEdgePort = await reservePort()
  const apiPort = await reservePort()
  const privateIngressPort = await reservePort()
  const privateOrigin = `https://127.0.0.1:${privateEdgePort}`
  const config: Config = {
    databaseUrl: input.databaseUrl,
    authSecret: randomBytes(32).toString("base64url"),
    authUrl: privateOrigin,
    webOrigin: privateOrigin,
    addonEncryptionKey: randomBytes(32),
    port: apiPort,
    bootstrapMode: "manual",
    trustProxy: false,
    ...(input.jellyfin ? { jellyfin: {
      url: input.jellyfin.origin,
      libraryId: input.jellyfin.libraryId,
      profileGrants: {
        [input.profileOneId]: input.jellyfin.profileOneGrant,
        [input.profileTwoId]: input.jellyfin.profileTwoGrant,
      },
      allowPrivateComposeHttp: false,
    } } : {}),
    ...(input.seerr ? { seerr: { url: input.seerr.url, allowPrivateComposeHttp: input.seerr.allowPrivateComposeHttp ?? false } } : {}),
  }

  input.onStage?.("building-root-app")
  const app = await buildApp(config, input.db, input.seerrFetch ? { seerrFetch: input.seerrFetch } : undefined)
  let privateApp: Awaited<ReturnType<typeof buildPrivateJellyfinApp>> = null
  const seerrFixture = input.seerr ? undefined : createSeerrBrowserFixture(input.db, apiPort, input.profileOneId, input.profileTwoId)
  const env = {
    STREAMSPACE_PRIVATE_INGRESS_HOST: "127.0.0.1",
    STREAMSPACE_PRIVATE_INGRESS_PORT: String(privateIngressPort),
  }
  const edges: ReturnType<typeof createHttpsServer>[] = []
  try {
    await app.listen({ host: "127.0.0.1", port: apiPort })
    input.onStage?.("root-app-listening")
    if (input.jellyfin) {
      privateApp = await buildPrivateJellyfinApp(config, input.db, env)
      if (!privateApp) throw new Error("The explicitly enabled disposable private listener did not start")
    }

    const privateEdge = createHttpsServer({ key, cert }, (request, response) => {
      if (request.url?.startsWith("/private/jellyfin/")) {
        if (input.jellyfin) proxy(request, response, privateIngressPort)
        else {
          response.writeHead(404, { "cache-control": "no-store" })
          response.end("Not found")
        }
        return
      }
      handleBuiltApp(request, response, apiPort, webDirectory, seerrFixture)
    })
    const publicEdge = createHttpsServer({ key, cert }, (request, response) => {
      if (request.url?.startsWith("/private/jellyfin/")) {
        response.writeHead(404, { "cache-control": "no-store" })
        response.end("Not found")
        return
      }
      handleBuiltApp(request, response, apiPort, webDirectory)
    })
    edges.push(privateEdge, publicEdge)
    await Promise.all([
      listenLoopback(privateEdge, privateEdgePort),
      listenLoopback(publicEdge, publicEdgePort),
    ])
    input.onStage?.("root-edge-ready")

    const publicOrigin = `https://127.0.0.1:${publicEdgePort}`
    const publicRoot = await requestLocalHttps(publicOrigin)
    if (publicRoot.status !== 200 || !publicRoot.body.includes("Streamspace")) {
      throw new Error("The ordinary public entry did not serve the built Streamspace root app")
    }
    if (input.jellyfin) {
      const spoofedPublic = await requestLocalHttps(
        `${publicOrigin}/private/jellyfin/${input.profileOneId}/${encodeURIComponent(input.jellyfin.itemId)}`,
        {
          range: "bytes=0-31",
          host: `127.0.0.1:${publicEdgePort}`,
          "x-forwarded-host": `127.0.0.1:${privateEdgePort}`,
          "x-forwarded-proto": "https",
        },
      )
      if (spoofedPublic.status !== 404) {
        throw new Error(`Public entry exposed the private media route despite spoofed forwarding headers (HTTP ${spoofedPublic.status})`)
      }
      console.log("PASS: public HTTPS root served the built Streamspace app; its private media route returned 404 even with forged forwarding headers.")
    }

    input.onStage?.("root-browser-smoke")
    await runBrowserSmoke(privateOrigin, {
      STREAMSPACE_AUTH_BROWSER_ORIGIN: privateOrigin,
      STREAMSPACE_AUTH_BROWSER_PUBLIC_ORIGIN: publicOrigin,
      STREAMSPACE_AUTH_BROWSER_EMAIL: input.email,
      STREAMSPACE_AUTH_BROWSER_PASSWORD: password,
      STREAMSPACE_AUTH_BROWSER_PROFILE_ID: input.profileOneId,
      STREAMSPACE_AUTH_BROWSER_SECOND_PROFILE_ID: input.profileTwoId,
      ...(input.jellyfin ? { STREAMSPACE_AUTH_BROWSER_ITEM_ID: input.jellyfin.itemId } : {}),
      STREAMSPACE_AUTH_BROWSER_USE_ROOT_APP: "1",
      ...(process.env.JELLYFIN_SMOKE_IMPORTED_TITLE ? { STREAMSPACE_AUTH_BROWSER_LIBRARY_TITLE: process.env.JELLYFIN_SMOKE_IMPORTED_TITLE } : {}),
      ...(input.seerr ? {
        STREAMSPACE_AUTH_BROWSER_SEERR_MODE: "live",
        STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_ONE_EMAIL: input.seerr.profileOne.email,
        STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_ONE_PASSWORD: input.seerr.profileOne.password,
        STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_TWO_EMAIL: input.seerr.profileTwo.email,
        STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_TWO_PASSWORD: input.seerr.profileTwo.password,
        ...(input.seerr.browserFixtureMediaId ? {
          STREAMSPACE_AUTH_BROWSER_SEERR_MEDIA_ID: String(input.seerr.browserFixtureMediaId),
        } : {}),
        ...(input.seerr.expectExisting ? { STREAMSPACE_AUTH_BROWSER_SEERR_EXPECT_EXISTING: "1" } : {}),
        STREAMSPACE_AUTH_BROWSER_SEERR_ONLY: input.jellyfin ? "0" : "1",
      } : { STREAMSPACE_AUTH_BROWSER_SEERR_FIXTURE: "1" }),
    })
  } finally {
    for (const edge of edges) await closeServer(edge)
    await privateApp?.close().catch(() => undefined)
    await app.close().catch(() => undefined)
    await rm(directory, { recursive: true, force: true })
  }
}

/**
 * A deterministic Seerr-shaped API attached only to the disposable loopback
 * HTTPS edge. It validates the real Better Auth cookie and uses the same
 * profile ownership guard as production routes. No Seerr service or external
 * request is involved.
 */
function createSeerrBrowserFixture(db: Database, apiPort: number, profileOneId: string, profileTwoId: string) {
  const requests = new Map<string, { status: "pending-approval" | "approved"; refreshes: number }>()
  return async (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse): Promise<boolean> => {
    const url = new URL(request.url ?? "/", "https://127.0.0.1")
    const match = url.pathname.match(/^\/v1\/profiles\/([^/]+)\/seerr\/(connection|requests|search)$/)
    if (!match) return false
    const profileId = decodeURIComponent(match[1] ?? "")
    const session = await readBetterAuthSession(request.headers.cookie, apiPort)
    if (!session || !(await canAccessProfile(db, session.userId, profileId))) {
      sendJson(response, { message: "Forbidden" }, 403)
      return true
    }
    if (profileId !== profileOneId && profileId !== profileTwoId) {
      if (request.method === "GET" && match[2] === "connection") {
        sendJson(response, { state: "profile-unlinked", canUnlink: false })
      } else if (request.method === "GET" && (match[2] === "requests" || match[2] === "search")) {
        sendJson(response, match[2] === "search"
          ? { state: "profile-unlinked" }
          : { state: "profile-unlinked", requests: [] })
      } else {
        sendJson(response, { message: "Profile is not linked in this synthetic fixture" }, 403)
      }
      return true
    }

    const key = `${profileId}:movie:81001`
    if (match[2] === "connection" && request.method === "GET") {
      sendJson(response, { state: "ready-for-read", canUnlink: false })
      return true
    }
    if (match[2] === "requests" && request.method === "GET") {
      const saved = requests.get(key)
      sendJson(response, {
        state: "ready-for-read",
        requests: saved ? [{
          type: "movie",
          title: "Profile A Fixture",
          availability: saved.status === "approved" ? "available" : "pending",
          requestStatus: saved.status,
        }] : [],
        hasMore: false,
        syntheticFixture: true,
      })
      return true
    }
    if (match[2] === "search" && request.method === "GET") {
      const query = url.searchParams.get("q")?.trim().toLowerCase()
      if (!query || query.length > 100) {
        sendJson(response, { message: "Invalid fixture search" }, 400)
        return true
      }
      const saved = requests.get(key)
      if (saved) {
        saved.refreshes += 1
        if (saved.refreshes >= 1) saved.status = "approved"
      }
      sendJson(response, {
        state: "ready",
        items: [{
          id: 81001,
          type: "movie",
          title: "Profile A Fixture",
          availability: saved?.status === "approved" ? "available" : saved ? "pending" : "unknown",
          requestStatus: saved?.status ?? "not-requested",
        }],
        hasMore: false,
        submissionMode: "mock",
      })
      return true
    }
    if (match[2] === "requests" && request.method === "POST") {
      const body = await readJsonBody(request)
      if (
        !body || body.mediaId !== 81001 || body.mediaType !== "movie" ||
        Object.keys(body).some((field) => field !== "mediaId" && field !== "mediaType")
      ) {
        sendJson(response, { message: "Invalid synthetic request" }, 400)
        return true
      }
      if (requests.has(key)) {
        sendJson(response, { message: "Duplicate synthetic request" }, 409)
        return true
      }
      requests.set(key, { status: "pending-approval", refreshes: 0 })
      sendJson(response, {
        state: "queued",
        mediaId: 81001,
        mediaType: "movie",
        availability: "pending",
        requestStatus: "pending-approval",
      }, 201)
      return true
    }
    sendJson(response, { message: "Method not allowed" }, 405)
    return true
  }
}

async function readBetterAuthSession(cookieHeader: string | undefined, apiPort: number): Promise<{ userId: string } | undefined> {
  if (!cookieHeader || cookieHeader.length > 16_384) return undefined
  return new Promise((resolvePromise) => {
    const upstream = httpRequest({
      hostname: "127.0.0.1",
      port: apiPort,
      method: "GET",
      path: "/api/auth/get-session",
      headers: { cookie: cookieHeader },
    }, (result) => {
      const chunks: Buffer[] = []
      result.on("data", (chunk: Buffer) => chunks.push(chunk))
      result.on("end", () => {
        if (result.statusCode !== 200) return resolvePromise(undefined)
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { user?: { id?: unknown } }
          resolvePromise(typeof body.user?.id === "string" ? { userId: body.user.id } : undefined)
        } catch {
          resolvePromise(undefined)
        }
      })
    })
    upstream.setTimeout(5_000, () => upstream.destroy())
    upstream.on("error", () => resolvePromise(undefined))
    upstream.end()
  })
}

async function readJsonBody(request: import("node:http").IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of request) {
      const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += value.length
      if (size > 8_192) return undefined
      chunks.push(value)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? body as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

function sendJson(response: import("node:http").ServerResponse, body: unknown, status = 200) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" })
  response.end(JSON.stringify(body))
}

function proxy(request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse, port: number) {
  const upstream = httpRequest({
    hostname: "127.0.0.1",
    port,
    method: request.method,
    path: request.url,
    headers: { ...request.headers, host: `127.0.0.1:${port}` },
  }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers)
    upstreamResponse.pipe(response)
  })
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(502, { "cache-control": "no-store" })
    response.end("Private test upstream unavailable")
  })
  request.pipe(upstream)
}

function handleBuiltApp(
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
  apiPort: number,
  webDirectory: string,
  seerrFixture?: (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => Promise<boolean>,
) {
  const pathname = new URL(request.url ?? "/", "https://127.0.0.1").pathname
  if (pathname.includes("/seerr/") && seerrFixture) {
    void seerrFixture(request, response).then((handled) => {
      if (!handled) proxy(request, response, apiPort)
    }).catch(() => sendJson(response, { message: "Synthetic request service unavailable" }, 502))
    return
  }
  if (pathname.startsWith("/api/") || pathname.startsWith("/v1/") || pathname === "/health") {
    proxy(request, response, apiPort)
    return
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { allow: "GET, HEAD" })
    response.end()
    return
  }
  const decoded = decodeURIComponent(pathname)
  const relative = decoded === "/" || !extname(decoded) ? "index.html" : decoded.slice(1)
  const file = resolve(webDirectory, relative)
  if (!file.startsWith(`${webDirectory}/`) && file !== join(webDirectory, "index.html")) {
    response.writeHead(404)
    response.end()
    return
  }
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".wasm": "application/wasm",
    ".ico": "image/x-icon",
  }
  void stat(file).then(() => {
    response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" })
    if (request.method === "HEAD") response.end()
    else createReadStream(file).pipe(response)
  }).catch(() => {
    response.writeHead(404)
    response.end()
  })
}

async function reservePort(): Promise<number> {
  const server = createNetServer()
  await new Promise<void>((resolvePromise, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolvePromise)
  })
  const address = server.address() as AddressInfo
  await new Promise<void>((resolvePromise, reject) => server.close((error) => error ? reject(error) : resolvePromise()))
  return address.port
}

async function listenLoopback(server: ReturnType<typeof createHttpsServer>, port: number): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", resolvePromise)
  })
}

async function closeServer(server: ReturnType<typeof createHttpsServer>): Promise<void> {
  if (!server.listening) return
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
}

async function requestLocalHttps(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, reject) => {
    const request = httpsRequest(url, { rejectUnauthorized: false, headers, timeout: 5_000 }, (response) => {
      const chunks: Buffer[] = []
      response.on("data", (chunk: Buffer) => chunks.push(chunk))
      response.on("end", () => resolvePromise({
        status: response.statusCode ?? 0,
        body: Buffer.concat(chunks).toString("utf8"),
      }))
    })
    request.once("timeout", () => request.destroy(new Error("Local HTTPS test request timed out")))
    request.once("error", reject)
    request.end()
  })
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: "ignore" })
    child.once("error", reject)
    child.once("close", (code) => code === 0 ? resolvePromise() : reject(new Error(`${command} exited with status ${code}`)))
  })
}

async function runBrowserSmoke(origin: string, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../../web/scripts/playback-browser-smoke.mjs", import.meta.url))], {
      stdio: "inherit",
      env: { ...process.env, ...env, STREAMSPACE_AUTH_BROWSER_ORIGIN: origin },
    })
    child.once("error", reject)
    child.once("close", (code) => code === 0 ? resolvePromise() : reject(new Error("The built root-app browser smoke failed")))
  })
}
