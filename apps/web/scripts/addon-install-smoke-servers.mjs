import { createServer } from "node:http"

const appOrigin = "http://localhost:3000"
const apiOrigin = "http://127.0.0.1:3004"
const manifestOrigin = "http://127.0.0.1:3005"
const profileId = "00000000-0000-4000-8000-000000000001"
const userId = "00000000-0000-4000-8000-000000000002"
const createdAt = new Date().toISOString()

const manifest = {
  id: "streamspace.local-manifest-smoke",
  version: "1.0.0",
  name: "Local Manifest Fixture",
  description: "Synthetic manifest for the add-on installation smoke check.",
  resources: ["catalog", "meta", { name: "stream", types: ["movie", "series"] }, "subtitles"],
  types: ["movie", "series"],
  catalogs: [
    { id: "popular", type: "movie", name: "Fixture Movies" },
    {
      id: "search",
      type: "series",
      name: "Fixture Search",
      extra: [{ name: "search", isRequired: true }],
    },
  ],
}

const recoveredManifest = {
  id: "streamspace.local-recovered-manifest-smoke",
  version: "1.0.0",
  name: "Recovered Manifest Fixture",
  description: "Synthetic manifest returned after one temporary failure.",
  resources: ["catalog", { name: "stream", types: ["movie"] }],
  types: ["movie"],
  catalogs: [{ id: "movies", type: "movie", name: "Recovered Movies" }],
}

const invalidManifest = {
  id: "streamspace.invalid-manifest-smoke",
  version: "",
  name: "Invalid Manifest Fixture",
  resources: [],
  types: [],
  catalogs: [],
}

const installed = []
let nextAddonNumber = 1
let transientAttempts = 0

function sendJson(response, body, status = 200) {
  response.statusCode = status
  response.setHeader("Content-Type", "application/json; charset=utf-8")
  response.setHeader("Cache-Control", "no-store")
  response.end(JSON.stringify(body))
}

function allowCors(response, credentials = false) {
  response.setHeader("Access-Control-Allow-Origin", appOrigin)
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
  response.setHeader("Access-Control-Allow-Headers", "Content-Type")
  response.setHeader("Vary", "Origin")
  if (credentials) response.setHeader("Access-Control-Allow-Credentials", "true")
}

function handleOptions(request, response, credentials = false) {
  allowCors(response, credentials)
  if (request.method !== "OPTIONS") return false
  response.statusCode = 204
  response.end()
  return true
}

async function readJson(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}

function normalizedManifestUrl(value) {
  const url = new URL(value)
  url.hash = ""
  return url.toString()
}

const apiServer = createServer(async (request, response) => {
  allowCors(response, true)
  if (handleOptions(request, response, true)) return
  const url = new URL(request.url ?? "/", apiOrigin)
  console.log(`[api] ${request.method} ${url.pathname}`)

  if (url.pathname === "/api/auth/get-session") {
    const now = new Date().toISOString()
    sendJson(response, {
      session: {
        id: "local-addon-install-session",
        userId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        createdAt: now,
        updatedAt: now,
      },
      user: {
        id: userId,
        email: "addon-smoke@example.test",
        name: "Local Add-on Smoke",
        role: "owner",
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
    })
    return
  }

  if (url.pathname === "/v1/admin/updates") {
    sendJson(response, { items: [] })
    return
  }
  if (url.pathname === "/v1/bootstrap") {
    sendJson(response, {
      households: [
        {
          id: "00000000-0000-4000-8000-000000000003",
          name: "Local Add-on Smoke",
          role: "owner",
          profiles: [{ id: profileId, name: "Fixture Profile", isKids: false }],
        },
      ],
    })
    return
  }
  if (url.pathname === `/v1/profiles/${profileId}/addons` && request.method === "GET") {
    sendJson(response, { addons: installed })
    return
  }
  if (url.pathname === `/v1/profiles/${profileId}/addons` && request.method === "POST") {
    const body = await readJson(request)
    const manifestUrl = normalizedManifestUrl(String(body.manifestUrl ?? ""))
    let addon = installed.find((candidate) => candidate.manifestUrl === manifestUrl)
    if (addon) {
      addon = Object.assign(addon, { manifest: body.manifest, enabled: true })
    } else {
      addon = {
        id: `00000000-0000-4000-8000-${String(nextAddonNumber++).padStart(12, "0")}`,
        manifestId: body.manifest?.id ?? "",
        manifestUrl,
        manifest: body.manifest,
        position: installed.length,
        enabled: true,
      }
      installed.push(addon)
    }
    sendJson(response, { id: addon.id }, 201)
    return
  }
  if (url.pathname.endsWith("/progress/operations")) {
    sendJson(response, { accepted: true, generation: 1, revision: 1 })
    return
  }
  if (url.pathname.includes("/progress/") && !url.pathname.endsWith("/operations")) {
    sendJson(response, { item: null })
    return
  }
  if (url.pathname.includes("/progress")) {
    sendJson(response, { items: [] })
    return
  }
  if (url.pathname.endsWith("/queue")) {
    sendJson(response, { items: [] })
    return
  }
  if (url.pathname.includes("/catalog/")) {
    sendJson(response, { metas: [] })
    return
  }
  if (url.pathname.startsWith("/v1/")) {
    sendJson(response, { items: [] })
    return
  }
  sendJson(response, { message: "Unknown local fixture endpoint." }, 404)
})

const manifestServer = createServer((request, response) => {
  allowCors(response)
  if (handleOptions(request, response)) return
  const url = new URL(request.url ?? "/", manifestOrigin)
  console.log(`[manifest] ${request.method} ${url.pathname}`)

  if (request.method !== "GET") {
    sendJson(response, { message: "Method not supported by local fixture." }, 405)
    return
  }
  if (url.pathname === "/manifest.json") {
    sendJson(response, manifest)
    return
  }
  if (url.pathname === "/invalid-manifest.json") {
    sendJson(response, invalidManifest)
    return
  }
  if (url.pathname === "/transient-manifest.json") {
    transientAttempts += 1
    if (transientAttempts === 1) {
      sendJson(response, { message: "Synthetic temporary outage." }, 503)
      return
    }
    sendJson(response, recoveredManifest)
    return
  }
  sendJson(response, { message: "Unknown local manifest fixture." }, 404)
})

const servers = [apiServer, manifestServer]
await Promise.all(
  servers.map(
    (server, index) =>
      new Promise((resolve, reject) => {
        server.once("error", reject)
        server.listen([3004, 3005][index], "0.0.0.0", resolve)
      }),
  ),
)

console.log(`Synthetic app API: ${apiOrigin}; local manifests: ${manifestOrigin}`)
console.log("Open http://localhost:3000/addon-install-smoke.html. No real account or remote add-on is used.")
console.log("Request logs include only local paths; query strings and request bodies are not logged.")

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  const closed = Promise.all(
    servers.map((server) => new Promise((resolve) => server.close(resolve))),
  )
  servers.forEach((server) => server.closeAllConnections())
  await closed
  process.exit(0)
}
process.on("SIGINT", () => void shutdown())
process.on("SIGTERM", () => void shutdown())
