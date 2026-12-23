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
import { hashPassword } from "better-auth/crypto"

interface Grant {
  userId: string
  accessToken: string
}

/**
 * Exercise the real built root app and production server routes in a disposable
 * two-listener composition. Both HTTPS entrypoints bind loopback only. The
 * private edge serves the same built root app and proxies /private/jellyfin to
 * the separate private API listener; the public edge never forwards that path.
 */
export async function runPrivateRootAppSmoke(input: {
  db: Database
  databaseUrl: string
  profileOneId: string
  profileTwoId: string
  ownerId: string
  email: string
  jellyfinOrigin: string
  jellyfinLibraryId: string
  profileOneGrant: Grant
  profileTwoGrant: Grant
  itemId: string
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
    jellyfin: {
      url: input.jellyfinOrigin,
      libraryId: input.jellyfinLibraryId,
      profileGrants: {
        [input.profileOneId]: input.profileOneGrant,
        [input.profileTwoId]: input.profileTwoGrant,
      },
      allowPrivateComposeHttp: false,
    },
  }

  const app = await buildApp(config, input.db)
  let privateApp: Awaited<ReturnType<typeof buildPrivateJellyfinApp>> = null
  const env = {
    STREAMSPACE_PRIVATE_INGRESS_HOST: "127.0.0.1",
    STREAMSPACE_PRIVATE_INGRESS_PORT: String(privateIngressPort),
  }
  const edges: ReturnType<typeof createHttpsServer>[] = []
  try {
    await app.listen({ host: "127.0.0.1", port: apiPort })
    privateApp = await buildPrivateJellyfinApp(config, input.db, env)
    if (!privateApp) throw new Error("The explicitly enabled disposable private listener did not start")

    const privateEdge = createHttpsServer({ key, cert }, (request, response) => {
      if (request.url?.startsWith("/private/jellyfin/")) {
        proxy(request, response, privateIngressPort)
        return
      }
      handleBuiltApp(request, response, apiPort, webDirectory)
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

    const publicOrigin = `https://127.0.0.1:${publicEdgePort}`
    const publicRoot = await requestLocalHttps(publicOrigin)
    if (publicRoot.status !== 200 || !publicRoot.body.includes("Streamspace")) {
      throw new Error("The ordinary public entry did not serve the built Streamspace root app")
    }
    const spoofedPublic = await requestLocalHttps(
      `${publicOrigin}/private/jellyfin/${input.profileOneId}/${encodeURIComponent(input.itemId)}`,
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

    await runBrowserSmoke(privateOrigin, {
      STREAMSPACE_AUTH_BROWSER_ORIGIN: privateOrigin,
      STREAMSPACE_AUTH_BROWSER_PUBLIC_ORIGIN: publicOrigin,
      STREAMSPACE_AUTH_BROWSER_EMAIL: input.email,
      STREAMSPACE_AUTH_BROWSER_PASSWORD: password,
      STREAMSPACE_AUTH_BROWSER_PROFILE_ID: input.profileOneId,
      STREAMSPACE_AUTH_BROWSER_SECOND_PROFILE_ID: input.profileTwoId,
      STREAMSPACE_AUTH_BROWSER_ITEM_ID: input.itemId,
      STREAMSPACE_AUTH_BROWSER_USE_ROOT_APP: "1",
    })
  } finally {
    for (const edge of edges) await closeServer(edge)
    await privateApp?.close().catch(() => undefined)
    await app.close().catch(() => undefined)
    await rm(directory, { recursive: true, force: true })
  }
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
) {
  const pathname = new URL(request.url ?? "/", "https://127.0.0.1").pathname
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
