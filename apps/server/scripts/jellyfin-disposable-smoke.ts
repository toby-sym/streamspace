import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, mkdir, rm, copyFile, writeFile, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawn } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { request as httpsRequest } from "node:https"
import { createServer as createNetServer } from "node:net"
import Fastify, { type FastifyInstance } from "fastify"
import sensible from "@fastify/sensible"
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import { createAuth, type Auth } from "../src/auth.js"
import { DEFAULT_AUTH_SETTINGS } from "../src/instance-auth.js"
import { createDatabase } from "../src/db/index.js"
import { accounts, householdMembers, households, profiles, users, watchProgress } from "../src/db/schema.js"
import { hashPassword } from "better-auth/crypto"
import { fromNodeHeaders } from "better-auth/node"
import type { Config } from "../src/config.js"
import type { RouteContext } from "../src/route-modules/context.js"
import { registerProgressRoutes } from "../src/route-modules/progress-routes.js"
import { registerProgressSyncRoutes } from "../src/route-modules/progress-sync-routes.js"
import { JellyfinLibraryAdapter } from "../src/jellyfin/library.js"
import { PrivateJellyfinPlaybackAdapter, registerPrivateJellyfinPlaybackRoutes } from "../src/jellyfin/private-playback.js"
import { registerJellyfinRoutes } from "../src/route-modules/jellyfin-routes.js"
import { canAccessProfile, requireUser } from "../src/route-modules/helpers.js"
import { startPrivateIngress } from "../src/private-ingress.js"
import { runPrivateRootAppSmoke } from "./jellyfin-private-root-app-smoke.js"

const image = "docker.io/jellyfin/jellyfin:12.4@sha256:fea863d0cd9ec445985d9c75fc6ed64e38a1d2766cf0c250a33d553f4fc1b771"
const minimumAvailableBytes = 8 * 1024 ** 3
const directory = await mkdtemp(join(tmpdir(), "streamspace-jellyfin-smoke-"))
const network = `streamspace-jf-${randomBytes(5).toString("hex")}`
const container = `streamspace-jf-${randomBytes(5).toString("hex")}`
let networkCreated = false
let containerCreated = false
let postgresContainer: StartedPostgreSqlContainer | undefined
let progressDatabase: ReturnType<typeof createDatabase> | undefined
let progressServer: FastifyInstance | undefined
let publicIngressServer: FastifyInstance | undefined
let privateIngressServer: FastifyInstance | undefined
let actualAuthEntry: FastifyInstance | undefined

const profileOneId = randomUUID()
const profileTwoId = randomUUID()
const profileThreeId = randomUUID()
const progressApiToken = randomBytes(32).toString("base64url")

async function reserveLoopbackPort(): Promise<number> {
  const server = createNetServer()
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Could not reserve a disposable loopback port")
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  return address.port
}

function run(command: string, args: string[], options: { quiet?: boolean } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk })
    child.once("error", reject)
    child.once("close", (code) => {
      if (code === 0) resolve(stdout.trim())
      else reject(new Error(options.quiet ? `${command} exited ${code}` : `${command} exited ${code}: ${stderr.slice(-500)}`))
    })
  })
}

function runWithInheritedOutput(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", env })
    child.once("error", reject)
    child.once("close", (code) => {
      if (code === 0) resolve()
      else reject(new Error(`The isolated Streamspace browser playback smoke exited with code ${code ?? "unknown"}`))
    })
  })
}

async function request(path: string, init: RequestInit = {}, token?: string): Promise<Response> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `MediaBrowser Token="${token}"` } : {}),
      ...init.headers,
    },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`Jellyfin ${init.method ?? "GET"} ${path.split("?")[0]} returned ${response.status}`)
  return response
}

async function json(path: string, init: RequestInit = {}, token?: string): Promise<any> {
  return request(path, init, token).then((response) => response.json())
}

async function waitForServer(): Promise<void> {
  for (let attempt = 0; attempt < 90; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/System/Info/Public`, { signal: AbortSignal.timeout(1_000) })
      await response.arrayBuffer()
      if (response.ok) {
        const startup = await fetch(`${baseUrl}/Startup/User`, { signal: AbortSignal.timeout(1_000) })
        await startup.arrayBuffer()
        if (startup.ok) return
      }
    } catch { /* server is still starting */ }
    await delay(1_000)
  }
  const state = await run("docker", ["inspect", "--format", "{{.State.Status}} exit={{.State.ExitCode}}", container], { quiet: true }).catch(() => "unavailable")
  const startupLog = await run("docker", ["logs", "--tail", "40", container], { quiet: true }).catch(() => "unavailable")
  throw new Error(`Jellyfin did not become ready within 90 seconds (container ${state}); startup log tail: ${startupLog}`)
}

const port = Number(process.env.JELLYFIN_SMOKE_PORT ?? "18096")
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid smoke port")
const baseUrl = `http://127.0.0.1:${port}`

async function cleanup(): Promise<void> {
  await progressServer?.close().catch(() => undefined)
  await publicIngressServer?.close().catch(() => undefined)
  await privateIngressServer?.close().catch(() => undefined)
  await actualAuthEntry?.close().catch(() => undefined)
  await progressDatabase?.pool.end().catch(() => undefined)
  await postgresContainer?.stop().catch(() => undefined)
  if (containerCreated) await run("docker", ["rm", "--force", container], { quiet: true }).catch(() => undefined)
  if (networkCreated) await run("docker", ["network", "rm", network], { quiet: true }).catch(() => undefined)
  try {
    await rm(directory, { recursive: true, force: true })
  } catch {
    const ownedPrefix = join(tmpdir(), "streamspace-jellyfin-smoke-")
    if (!directory.startsWith(ownedPrefix)) throw new Error("Refusing cleanup outside the disposable smoke directory")
    await run("sudo", ["-n", "rm", "-rf", "--", directory], { quiet: true })
  }
}

try {
  let availableKiB = Number(process.env.JELLYFIN_SMOKE_AVAILABLE_KIB)
  if (!process.env.JELLYFIN_SMOKE_AVAILABLE_KIB) {
    try {
      const dockerRoot = await run("docker", ["info", "--format", "{{.DockerRootDir}}"])
      const disk = await run("df", ["-Pk", dockerRoot])
      availableKiB = Number(disk.trim().split(/\n/).at(-1)?.trim().split(/\s+/).at(3))
    } catch {
      throw new Error("Cannot inspect Docker data-root storage; image pull was not attempted")
    }
  }
  const availableBytes = availableKiB * 1024
  console.log(`Docker storage preflight: ${(availableBytes / 1024 ** 3).toFixed(1)} GiB available; ${(minimumAvailableBytes / 1024 ** 3).toFixed(0)} GiB required`)
  if (!Number.isFinite(availableBytes) || availableBytes < minimumAvailableBytes) {
    throw new Error("Runner storage preflight failed; Jellyfin image pull was not attempted")
  }

  const mediaA = join(directory, "profile-a")
  const mediaB = join(directory, "profile-b")
  const titleA = "Profile A Fixture"
  const titleB = "Profile B Fixture"
  const movieDirectoryA = join(mediaA, `${titleA} (2024)`)
  const movieDirectoryB = join(mediaB, `${titleB} (2024)`)
  const movieFileA = join(movieDirectoryA, `${titleA} (2024).mp4`)
  const movieFileB = join(movieDirectoryB, `${titleB} (2024).mp4`)
  const runnerUid = await run("id", ["-u"])
  const runnerGid = await run("id", ["-g"])
  await Promise.all([
    mkdir(movieDirectoryA, { recursive: true }),
    mkdir(movieDirectoryB, { recursive: true }),
    mkdir(join(directory, "config")),
    mkdir(join(directory, "cache")),
  ])
  await run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=24:d=30",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=30", "-c:v", "libx264",
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", "-shortest", movieFileA,
  ], { quiet: true })
  await copyFile(movieFileA, movieFileB)
  await writeFile(join(movieDirectoryA, "movie.nfo"), `<movie><title>${titleA}</title><year>2024</year><lockdata>true</lockdata></movie>`)
  await writeFile(join(movieDirectoryB, "movie.nfo"), `<movie><title>${titleB}</title><year>2024</year><lockdata>true</lockdata></movie>`)

  // Jellyfin checks its public plugin manifest during startup. Keep the
  // service unpublished except on runner loopback, but allow the container's
  // normal bridge egress so this official startup check does not stall.
  await run("docker", ["network", "create", network])
  networkCreated = true
  await run("docker", ["pull", image])
  await run("docker", [
    "run", "--detach", "--name", container, "--user", `${runnerUid}:${runnerGid}`, "--network", network,
    "--publish", `127.0.0.1:${port}:8096`,
    "--mount", `type=bind,source=${join(directory, "config")},target=/config`,
    "--mount", `type=bind,source=${join(directory, "cache")},target=/cache`,
    "--mount", `type=bind,source=${mediaA},target=/media/profile-a,readonly`,
    "--mount", `type=bind,source=${mediaB},target=/media/profile-b,readonly`,
    image,
  ])
  containerCreated = true
  await waitForServer()
  const publicServerInfo = await json("/System/Info/Public")
  const reportedVersion = String(publicServerInfo.Version ?? "unknown")
  if (!reportedVersion.startsWith("12.4")) {
    throw new Error(`Compose-pinned Jellyfin image reported unexpected version ${reportedVersion}`)
  }
  console.log(`PASS: exact Compose-pinned Jellyfin image reported server version ${reportedVersion}`)

  const ownerPassword = randomBytes(32).toString("base64url")
  await request("/Startup/User", { method: "POST", body: JSON.stringify({ Name: "streamspace-smoke-owner", Password: ownerPassword }) })
  await request("/Startup/Complete", { method: "POST", body: "{}" })
  const ownerAuth = await json("/Users/AuthenticateByName", {
    method: "POST",
    headers: { authorization: 'MediaBrowser Client="Streamspace Smoke", Device="CI", DeviceId="streamspace-jellyfin-smoke", Version="1"' },
    body: JSON.stringify({ Username: "streamspace-smoke-owner", Pw: ownerPassword }),
  })
  const ownerToken = ownerAuth.AccessToken as string | undefined
  const ownerId = ownerAuth.User?.Id as string | undefined
  if (!ownerToken || !ownerId) throw new Error("Owner authentication returned incomplete data")

  for (const [name, path] of [["Profile A", "/media/profile-a"], ["Profile B", "/media/profile-b"]]) {
    const query = new URLSearchParams({ name, collectionType: "movies", paths: path, refreshLibrary: "true" })
    await request(`/Library/VirtualFolders?${query}`, { method: "POST", body: JSON.stringify({ LibraryOptions: { EnableInternetProviders: false, SaveLocalMetadata: true } }) }, ownerToken)
  }
  const folders = await json("/Library/VirtualFolders", {}, ownerToken)
  const folderA = folders.find((folder: any) => folder.Name === "Profile A")?.ItemId as string | undefined
  const folderB = folders.find((folder: any) => folder.Name === "Profile B")?.ItemId as string | undefined
  if (!folderA || !folderB) throw new Error("Jellyfin did not return both disposable library IDs")
  const folderAInfo = folders.find((folder: any) => folder.ItemId === folderA)
  const folderBInfo = folders.find((folder: any) => folder.ItemId === folderB)
  if (!Array.isArray(folderAInfo?.Locations) || !folderAInfo.Locations.includes("/media/profile-a") ||
      !Array.isArray(folderBInfo?.Locations) || !folderBInfo.Locations.includes("/media/profile-b")) {
    throw new Error("Jellyfin did not retain the configured disposable media paths")
  }
  if (folders.find((folder: any) => folder.ItemId === folderA)?.LibraryOptions?.EnableInternetProviders !== false || folders.find((folder: any) => folder.ItemId === folderB)?.LibraryOptions?.EnableInternetProviders !== false) {
    throw new Error("Jellyfin did not keep Internet metadata providers disabled for the disposable fixture libraries")
  }
  console.log("PASS: generated fixture libraries have Jellyfin Internet metadata providers disabled.")

  async function createRestrictedUser(name: string, libraryId: string): Promise<{ id: string; token: string }> {
    const password = randomBytes(32).toString("base64url")
    const user = await json("/Users/New", { method: "POST", body: JSON.stringify({ Name: name, Password: password }) }, ownerToken)
    const policy = await json(`/Users/${encodeURIComponent(user.Id)}`, {}, ownerToken)
    if (!policy.Policy || typeof policy.Policy !== "object") throw new Error("Jellyfin user policy was missing")
    const restrictedPolicy = { ...policy.Policy, IsAdministrator: false, EnableAllFolders: false, EnabledFolders: [libraryId] }
    await request(`/Users/${encodeURIComponent(user.Id)}/Policy`, { method: "POST", body: JSON.stringify(restrictedPolicy) }, ownerToken)
    const auth = await json("/Users/AuthenticateByName", {
      method: "POST",
      headers: { authorization: 'MediaBrowser Client="Streamspace Smoke", Device="CI", DeviceId="streamspace-jellyfin-smoke", Version="1"' },
      body: JSON.stringify({ Username: name, Pw: password }),
    })
    if (!auth.AccessToken || !auth.User?.Id) throw new Error("Disposable user authentication returned incomplete data")
    return { id: auth.User.Id, token: auth.AccessToken }
  }

  const profileA = await createRestrictedUser("streamspace-profile-a", folderA)
  const profileB = await createRestrictedUser("streamspace-profile-b", folderB)
  const grants = new Map([
    ["profile-a", { userId: profileA.id, accessToken: profileA.token }],
    ["profile-b", { userId: profileB.id, accessToken: profileB.token }],
  ])
  const grantForProfile = async (profileId: string) => grants.get(profileId) ?? null
  const adapterA = new JellyfinLibraryAdapter(baseUrl, folderA, grantForProfile)
  const adapterB = new JellyfinLibraryAdapter(baseUrl, folderB, grantForProfile)
  await request("/Library/Refresh", { method: "POST" }, ownerToken)
  console.log("PASS: explicitly started a local Jellyfin library refresh after both fixture folders and restricted profiles were ready.")

  async function waitForMovie(adapter: JellyfinLibraryAdapter, profileId: string, title: string) {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const items = await adapter.listMovies(profileId)
      const match = items?.find((item) => item.name === title)
      if (match) return match
      await delay(1_000)
    }
    throw new Error(`Jellyfin library scan did not find expected fixture: ${title}`)
  }
  async function fixtureOrDiagnose(adapter: JellyfinLibraryAdapter, profileId: string, title: string, userId: string, userToken: string, folderId: string, mediaPath: string) {
    try {
      return await waitForMovie(adapter, profileId, title)
    } catch (error) {
      const info = await json("/System/Info/Public").catch(() => ({}))
      const direct = await json(`/Users/${encodeURIComponent(userId)}/Items?ParentId=${encodeURIComponent(folderId)}&IncludeItemTypes=Movie&Recursive=true`, {}, userToken).catch(() => null)
      const ownerItems = await json(`/Users/${encodeURIComponent(ownerId)}/Items?ParentId=${encodeURIComponent(folderId)}&IncludeItemTypes=Movie&Recursive=true`, {}, ownerToken).catch(() => null)
      const profileRecord = await json(`/Users/${encodeURIComponent(userId)}`, {}, ownerToken).catch(() => null)
      const folders = await json("/Library/VirtualFolders", {}, ownerToken).catch(() => [])
      const folderExists = Array.isArray(folders) && folders.some((folder: any) => folder?.ItemId === folderId)
      const profileFolderAllowed = Array.isArray(profileRecord?.Policy?.EnabledFolders) && profileRecord.Policy.EnabledFolders.includes(folderId)
      const ownerNames = Array.isArray(ownerItems?.Items) ? ownerItems.Items.slice(0, 8).map((item: any) => item?.Name).filter((name: unknown) => typeof name === "string") : []
      const names = Array.isArray(direct?.Items) ? direct.Items.slice(0, 8).map((item: any) => item?.Name).filter((name: unknown) => typeof name === "string") : []
      const mountedFiles = await run("docker", ["exec", container, "find", mediaPath, "-maxdepth", "3", "-type", "f", "-printf", "%P\\n"], { quiet: true }).catch(() => "unavailable")
      const mountedFileStat = await run("docker", ["exec", container, "stat", "-c", "%a:%s:%u:%g", join(mediaPath, `${title} (2024)`, `${title} (2024).mp4`)], { quiet: true }).catch(() => "unavailable")
      const rawLogs = await run("docker", ["logs", "--tail", "200", container], { quiet: true }).catch(() => "")
      const safeLogLines = rawLogs.split(/\r?\n/)
        .filter((line) => /scan|library|media|file|error|warn|path/i.test(line))
        .filter((line) => !/password|secret|token|authorization|api[_-]?key/i.test(line))
        .slice(-20)
        .map((line) => line.replace(/https?:\/\/[^\s)]+/gi, "[URL redacted]"))
      console.log(`Jellyfin safe scan diagnostics: ${safeLogLines.join(" | ") || "no matching safe log lines"}`)
      console.log(`Jellyfin fixture diagnostic: version=${String(info.Version ?? "unknown")}; folder exists=${folderExists}; profile folder allowed=${profileFolderAllowed}; profile item count=${String(direct?.TotalRecordCount ?? names.length)}; owner item count=${String(ownerItems?.TotalRecordCount ?? ownerNames.length)}; owner has expected title=${ownerNames.includes(title)}; profile names=${names.join("|") || "none"}; mounted files=${mountedFiles.replace(/\n/g, "|") || "none"}; mounted file stat=${mountedFileStat}`)
      throw error
    }
  }
  const movieA = await fixtureOrDiagnose(adapterA, "profile-a", "Profile A Fixture", profileA.id, profileA.token, folderA, "/media/profile-a")
  const movieB = await fixtureOrDiagnose(adapterB, "profile-b", "Profile B Fixture", profileB.id, profileB.token, folderB, "/media/profile-b")
  async function visibleItems(adapter: JellyfinLibraryAdapter, profileId: string) {
    try {
      return await adapter.listMovies(profileId)
    } catch (error) {
      if (error instanceof Error && /Jellyfin library request failed \((?:401|403)\)/.test(error.message)) return null
      throw error
    }
  }
  const visibleToA = await visibleItems(adapterA, "profile-a")
  const visibleToBFromA = await visibleItems(adapterA, "profile-b")
  const visibleToB = await visibleItems(adapterB, "profile-b")
  const visibleToAFromB = await visibleItems(adapterB, "profile-a")
  if (!visibleToA?.some((item) => item.id === movieA.id)) throw new Error("Profile A could not list its own fixture")
  if (visibleToBFromA?.length) throw new Error("Profile B could see profile A's configured library")
  if (!visibleToB?.some((item) => item.id === movieB.id)) throw new Error("Profile B could not list its own fixture")
  if (visibleToAFromB?.length) throw new Error("Profile A could see profile B's configured library")
  if ((await adapterA.playbackCapability("profile-a", movieB.id))?.state !== "not-found") {
    throw new Error("Profile A playback membership check exposed profile B's item")
  }
  console.log("PASS: profile-restricted users list only their configured synthetic libraries")
  console.log("PASS: profile A playback membership rejects profile B's fixture")

  const capability = await adapterA.playbackCapability("profile-a", movieA.id)
  if (capability?.state !== "direct-play") throw new Error(`Expected direct-play capability, received ${capability?.state ?? "unlinked"}`)
  console.log("PASS: Streamspace adapter reports direct-play for the generated H.264/AAC fixture")

  const playbackInfo = await json(`/Items/${encodeURIComponent(movieA.id.slice("jellyfin:".length))}/PlaybackInfo?UserId=${encodeURIComponent(profileA.id)}`, {
    method: "POST",
    body: JSON.stringify({ UserId: profileA.id, EnableDirectPlay: true, EnableDirectStream: true, EnableTranscoding: true, AutoOpenLiveStream: false }),
  }, profileA.token)
  const mediaSourceId = playbackInfo.MediaSources?.[0]?.Id as string | undefined
  if (!mediaSourceId) throw new Error("Playback-info did not return an authorized media source")
  const range = await fetch(`${baseUrl}/Videos/${encodeURIComponent(movieA.id.slice("jellyfin:".length))}/stream?static=true&MediaSourceId=${encodeURIComponent(mediaSourceId)}`, {
    headers: { authorization: `MediaBrowser Token="${profileA.token}"`, range: "bytes=0-1023" },
    signal: AbortSignal.timeout(10_000),
  })
  if (range.status !== 206 || !/^bytes 0-\d+\//i.test(range.headers.get("content-range") ?? "")) {
    throw new Error(`Authenticated byte-range check failed (${range.status}; Content-Range ${range.headers.has("content-range") ? "present" : "missing"})`)
  }
  const directRangeBytes = Buffer.from(await range.arrayBuffer())
  if (directRangeBytes.length !== 1024) throw new Error("Jellyfin did not return the expected bounded range length")
  console.log("PASS: authenticated media request returned HTTP 206 for a bounded byte range")

  if (process.env.STREAMSPACE_PRIVATE_INGRESS_SMOKE === "1") {
    const keyPath = join(directory, "private-ingress-fixture.key")
    const certPath = join(directory, "private-ingress-fixture.crt")
    await run("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", keyPath, "-out", certPath, "-days", "1",
      "-subj", "/CN=127.0.0.1",
      "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
    ], { quiet: true })
    const key = await readFile(keyPath)
    const certificate = await readFile(certPath)
    const profilesBySession = new Map([
      ["private-smoke-session-a", "profile-a"],
      ["private-smoke-session-b", "profile-b"],
    ])
    let upstreamMediaRequests = 0

    privateIngressServer = Fastify({ https: { key, cert: certificate } })
    privateIngressServer.get("/private-media/:profileId/:itemId", async (request, reply) => {
      const query = request.query as Record<string, unknown>
      if (Object.keys(query).length > 0) return reply.code(400).send({ state: "invalid-request" })
      const sessionId = request.headers.cookie
        ?.split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith("streamspace-session="))
        ?.slice("streamspace-session=".length)
      const sessionProfile = sessionId ? profilesBySession.get(sessionId) : undefined
      if (!sessionProfile) return reply.code(401).send({ state: "unauthorized" })
      const { profileId, itemId } = request.params as { profileId: string; itemId: string }
      if (sessionProfile !== profileId) return reply.code(403).send({ state: "forbidden" })
      const grant = grants.get(profileId)
      if (!grant) return reply.code(401).send({ state: "grant-unavailable" })
      const adapter = profileId === "profile-a" ? adapterA : adapterB
      const capability = await adapter.playbackCapability(profileId, itemId)
      if (capability?.state === "not-found") return reply.code(404).send({ state: "not-found" })
      if (capability?.state !== "direct-play") return reply.code(415).send({ state: "unsupported" })

      const upstreamItemId = itemId.slice("jellyfin:".length)
      if (!upstreamItemId || upstreamItemId.includes("/")) return reply.code(404).send({ state: "not-found" })
      const mediaUrl = new URL(`Videos/${encodeURIComponent(upstreamItemId)}/stream`, baseUrl)
      mediaUrl.searchParams.set("static", "true")
      mediaUrl.searchParams.set("MediaSourceId", mediaSourceId)
      const rangeHeader = request.headers.range
      upstreamMediaRequests += 1
      const upstream = await fetch(mediaUrl, {
        headers: {
          authorization: `MediaBrowser Token="${grant.accessToken}"`,
          ...(typeof rangeHeader === "string" ? { range: rangeHeader } : {}),
        },
        signal: AbortSignal.timeout(10_000),
      })
      const body = Buffer.from(await upstream.arrayBuffer())
      for (const header of ["content-type", "content-range", "accept-ranges"]) {
        const value = upstream.headers.get(header)
        if (value) reply.header(header, value)
      }
      return reply.code(upstream.status).header("cache-control", "no-store").send(body)
    })

    publicIngressServer = Fastify({ https: { key, cert: certificate } })
    const privateOrigin = await privateIngressServer.listen({ port: 0, host: "127.0.0.1" })
    const publicOrigin = await publicIngressServer.listen({ port: 0, host: "127.0.0.1" })

    type LocalHttpsResponse = {
      status: number
      headers: Record<string, string | string[] | undefined>
      body: Buffer
    }
    function localHttpsRequest(
      url: string,
      headers: Record<string, string> = {},
    ): Promise<LocalHttpsResponse> {
      return new Promise((resolve, reject) => {
        const request = httpsRequest(url, { ca: certificate, headers }, (response) => {
          const chunks: Buffer[] = []
          response.on("data", (chunk: Buffer | string) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          })
          response.on("end", () => {
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers as LocalHttpsResponse["headers"],
              body: Buffer.concat(chunks),
            })
          })
        })
        request.on("error", reject)
        request.end()
      })
    }

    const mediaPath = `/private-media/profile-a/${encodeURIComponent(movieA.id)}`
    const publicBaseline = upstreamMediaRequests
    const publicResponse = await localHttpsRequest(`${publicOrigin}${mediaPath}`, {
      cookie: "streamspace-session=private-smoke-session-a",
      range: "bytes=0-1023",
    })
    if (publicResponse.status !== 404 || upstreamMediaRequests !== publicBaseline) {
      throw new Error("The public app entry forwarded a private media request")
    }

    const anonymous = await localHttpsRequest(`${privateOrigin}${mediaPath}`, { range: "bytes=0-1023" })
    if (anonymous.status !== 401 || upstreamMediaRequests !== publicBaseline) {
      throw new Error("The private HTTPS entry accepted a request without a Streamspace session")
    }
    const crossProfile = await localHttpsRequest(`${privateOrigin}${mediaPath}`, {
      cookie: "streamspace-session=private-smoke-session-b",
      range: "bytes=0-1023",
    })
    if (crossProfile.status !== 403 || upstreamMediaRequests !== publicBaseline) {
      throw new Error("The private HTTPS entry allowed a session to request another profile's item")
    }
    const arbitraryUpstream = await localHttpsRequest(`${privateOrigin}${mediaPath}?url=https%3A%2F%2Fexample.test%2Fmedia`, {
      cookie: "streamspace-session=private-smoke-session-a",
      range: "bytes=0-1023",
    })
    if (arbitraryUpstream.status !== 400 || upstreamMediaRequests !== publicBaseline) {
      throw new Error("The private HTTPS entry accepted an arbitrary upstream URL")
    }

    const authorized = await localHttpsRequest(`${privateOrigin}${mediaPath}`, {
      cookie: "streamspace-session=private-smoke-session-a",
      range: "bytes=0-1023",
    })
    const responseSurface = `${privateOrigin}${mediaPath} ${JSON.stringify(authorized.headers)}`
    if (
      authorized.status !== 206 ||
      authorized.headers["content-range"] === undefined ||
      !authorized.body.equals(directRangeBytes) ||
      responseSurface.includes(profileA.token) ||
      authorized.body.toString("latin1").includes(profileA.token)
    ) {
      throw new Error("The private HTTPS entry did not return the authorized Jellyfin range safely")
    }
    console.log("PASS: private HTTPS fixture returned the selected Jellyfin bytes through a same-origin Range request without a client Jellyfin token.")

    grants.delete("profile-a")
    const afterRevocation = await localHttpsRequest(`${privateOrigin}${mediaPath}`, {
      cookie: "streamspace-session=private-smoke-session-a",
      range: "bytes=0-1023",
    })
    if (afterRevocation.status !== 401 || upstreamMediaRequests !== publicBaseline + 1) {
      throw new Error("The private HTTPS entry forwarded media after the profile grant was revoked")
    }
    console.log("PASS: public, anonymous, cross-profile, arbitrary-upstream, and revoked-grant requests did not forward media.")
  }

  if (process.env.STREAMSPACE_AUTH_INGRESS_SMOKE === "1") {
    postgresContainer = await new PostgreSqlContainer("postgres:16-alpine").start()
    progressDatabase = createDatabase(postgresContainer.getConnectionUri())
    await migrate(progressDatabase.db, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname })

    const ownerId = randomUUID()
    const outsiderId = randomUUID()
    const ownerHouseholdId = randomUUID()
    const outsiderHouseholdId = randomUUID()
    const now = new Date()
    await progressDatabase.db.insert(users).values([
      { id: ownerId, name: "Private Ingress Owner", email: "private-ingress-owner@example.test", role: "owner" },
      { id: outsiderId, name: "Private Ingress Outsider", email: "private-ingress-outsider@example.test", role: "member" },
    ])
    await progressDatabase.db.insert(households).values([
      { id: ownerHouseholdId, name: "Private Ingress Owner Household" },
      { id: outsiderHouseholdId, name: "Private Ingress Outsider Household" },
    ])
    await progressDatabase.db.insert(householdMembers).values([
      { householdId: ownerHouseholdId, userId: ownerId, role: "owner" },
      { householdId: outsiderHouseholdId, userId: outsiderId, role: "owner" },
    ])
    await progressDatabase.db.insert(profiles).values([
      { id: profileOneId, householdId: ownerHouseholdId, name: "Private Profile A" },
      { id: profileTwoId, householdId: ownerHouseholdId, name: "Private Profile B" },
      { id: profileThreeId, householdId: outsiderHouseholdId, name: "Unlinked Outsider Profile" },
    ])

    const secondOwnerGrant = await createRestrictedUser("streamspace-profile-b-http", folderA)
    const profileGrants = new Map([
      [profileOneId, { userId: profileA.id, accessToken: profileA.token }],
      [profileTwoId, { userId: secondOwnerGrant.id, accessToken: secondOwnerGrant.token }],
    ])
    const profileAdapter = new JellyfinLibraryAdapter(
      baseUrl,
      folderA,
      async (profileId) => profileGrants.get(profileId) ?? null,
    )
    const playbackInfoForB = await json(
      `/Items/${encodeURIComponent(movieA.id.slice("jellyfin:".length))}/PlaybackInfo?UserId=${encodeURIComponent(secondOwnerGrant.id)}`,
      {
        method: "POST",
        body: JSON.stringify({
          UserId: secondOwnerGrant.id,
          EnableDirectPlay: true,
          EnableDirectStream: true,
          EnableTranscoding: true,
          AutoOpenLiveStream: false,
        }),
      },
      secondOwnerGrant.token,
    )
    const mediaSourceIdForB = playbackInfoForB.MediaSources?.[0]?.Id as string | undefined
    if (!mediaSourceIdForB) throw new Error("Second profile received no authorized media source")
    const sourceIds = new Map([
      [profileOneId, mediaSourceId],
      [profileTwoId, mediaSourceIdForB],
    ])

    type FixtureSession = { userId: string; email: string; id: string }
    const sessionA: FixtureSession = { userId: ownerId, email: "private-ingress-owner@example.test", id: randomUUID() }
    const sessionForLogout: FixtureSession = { ...sessionA, id: randomUUID() }
    const sessionForRevocation: FixtureSession = { ...sessionA, id: randomUUID() }
    const outsiderSession: FixtureSession = { userId: outsiderId, email: "private-ingress-outsider@example.test", id: randomUUID() }
    const sessions = new Map<string, FixtureSession>([
      ["synthetic-session-a", sessionA],
      ["synthetic-session-logout", sessionForLogout],
      ["synthetic-session-revocation", sessionForRevocation],
      ["synthetic-session-outsider", outsiderSession],
    ])
    const activeProfileBySession = new Map<string, string>([
      [sessionA.id, profileOneId],
      [sessionForLogout.id, profileTwoId],
      [sessionForRevocation.id, profileTwoId],
      [outsiderSession.id, profileThreeId],
    ])
    const auth = {
      api: {
        getSession: async ({ headers }: { headers: Headers }) => {
          const cookie = headers.get("cookie")
            ?.split(";")
            .map((part) => part.trim())
            .find((part) => part.startsWith("better-auth.session_token="))
            ?.slice("better-auth.session_token=".length)
          const session = cookie ? sessions.get(cookie) : undefined
          if (!session) return null
          return {
            user: { id: session.userId, email: session.email },
            session: { id: session.id, createdAt: now },
          }
        },
      },
    } as unknown as Auth

    const privateKeyPath = join(directory, "auth-private-entry.key")
    const privateCertPath = join(directory, "auth-private-entry.crt")
    await run("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", privateKeyPath, "-out", privateCertPath, "-days", "1",
      "-subj", "/CN=127.0.0.1",
      "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
    ], { quiet: true })
    const privateKey = await readFile(privateKeyPath)
    const privateCert = await readFile(privateCertPath)
    const privateEntry = Fastify({ https: { key: privateKey, cert: privateCert } })
    const publicEntry = Fastify({ https: { key: privateKey, cert: privateCert } })
    let forwardedRanges = 0
    try {
      await privateEntry.register(sensible)
      registerJellyfinRoutes(privateEntry, { auth, db: progressDatabase.db, jellyfin: profileAdapter } as RouteContext)
      privateEntry.get("/test-only/private-media/:profileId/:itemId", async (request, reply) => {
        if (request.headers.authorization) return reply.code(400).send({ state: "unexpected-client-authorization" })
        const query = request.query as Record<string, unknown>
        if (Object.keys(query).length > 0) return reply.code(400).send({ state: "invalid-request" })
        const user = await requireUser(request, reply, auth)
        if (!user) return
        const { profileId, itemId } = request.params as { profileId: string; itemId: string }
        if (!(await canAccessProfile(progressDatabase!.db, user.id, profileId))) return reply.forbidden()
        if (!user.sessionId || activeProfileBySession.get(user.sessionId) !== profileId) return reply.forbidden()
        const grant = profileGrants.get(profileId)
        if (!grant) return reply.unauthorized()
        const capability = await profileAdapter.playbackCapability(profileId, itemId)
        if (capability?.state === "not-found") return reply.notFound()
        if (capability?.state !== "direct-play") return reply.code(415).send({ state: "unsupported" })
        const upstreamItemId = itemId.startsWith("jellyfin:") ? itemId.slice("jellyfin:".length) : ""
        if (!upstreamItemId || upstreamItemId.includes("/")) return reply.notFound()
        const mediaSourceIdForProfile = sourceIds.get(profileId)
        if (!mediaSourceIdForProfile) return reply.notFound()
        const upstreamUrl = new URL(`Videos/${encodeURIComponent(upstreamItemId)}/stream`, baseUrl)
        upstreamUrl.searchParams.set("static", "true")
        upstreamUrl.searchParams.set("MediaSourceId", mediaSourceIdForProfile)
        const rangeHeader = request.headers.range
        const upstreamHeaders = new Headers({
          authorization: `MediaBrowser Token="${grant.accessToken}"`,
          ...(typeof rangeHeader === "string" ? { range: rangeHeader } : {}),
        })
        if (upstreamHeaders.has("cookie")) throw new Error("Synthetic session cookie was forwarded upstream")
        forwardedRanges += 1
        const upstream = await fetch(upstreamUrl, { headers: upstreamHeaders, signal: AbortSignal.timeout(10_000) })
        const body = Buffer.from(await upstream.arrayBuffer())
        for (const name of ["content-type", "content-range", "accept-ranges"]) {
          const value = upstream.headers.get(name)
          if (value) reply.header(name, value)
        }
        return reply.code(upstream.status).header("cache-control", "no-store").send(body)
      })

      const privateOrigin = await privateEntry.listen({ port: 0, host: "127.0.0.1" })
      const publicOrigin = await publicEntry.listen({ port: 0, host: "127.0.0.1" })
      type LocalResponse = {
        status: number
        headers: Record<string, string | string[] | undefined>
        body: Buffer
      }
      function localRequest(url: string, cookie?: string): Promise<LocalResponse> {
        return new Promise((resolve, reject) => {
          const request = httpsRequest(url, {
            ca: privateCert,
            headers: {
              ...(cookie ? { cookie: `better-auth.session_token=${cookie}` } : {}),
              range: "bytes=0-1023",
            },
          }, (response) => {
            const chunks: Buffer[] = []
            response.on("data", (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
            response.on("end", () => resolve({
              status: response.statusCode ?? 0,
              headers: response.headers as LocalResponse["headers"],
              body: Buffer.concat(chunks),
            }))
          })
          request.on("error", reject)
          request.end()
        })
      }
      const apiProfilePath = `/v1/profiles/${profileOneId}/jellyfin/library`
      const ownerLibrary = await localRequest(`${privateOrigin}${apiProfilePath}`, "synthetic-session-a")
      if (ownerLibrary.status !== 200 || !ownerLibrary.body.toString().includes(movieA.name) ||
          ownerLibrary.body.toString().includes(profileA.token) || ownerLibrary.headers["set-cookie"]) {
        throw new Error("Production Jellyfin profile route did not safely accept the synthetic session cookie")
      }
      const foreignOwnedProfile = await localRequest(`${privateOrigin}/v1/profiles/${profileThreeId}/jellyfin/library`, "synthetic-session-a")
      if (foreignOwnedProfile.status !== 403) throw new Error(`Unexpected cross-household profile status ${foreignOwnedProfile.status}`)
      const unlinkedProfile = await localRequest(`${privateOrigin}/v1/profiles/${profileThreeId}/jellyfin/library`, "synthetic-session-outsider")
      if (unlinkedProfile.status !== 200 || !unlinkedProfile.body.toString().includes("profile-unlinked")) {
        throw new Error("Production route did not safely return the unlinked state for an owned profile")
      }
      const publicBaseline = forwardedRanges
      const publicAttempt = await localRequest(`${publicOrigin}/test-only/private-media/${profileOneId}/${encodeURIComponent(movieA.id)}`, "synthetic-session-a")
      if (publicAttempt.status !== 404 || forwardedRanges !== publicBaseline) throw new Error("Public app entry forwarded a private Range request")

      const firstProfileRangePath = `/test-only/private-media/${profileOneId}/${encodeURIComponent(movieA.id)}`
      const firstProfileRange = await localRequest(`${privateOrigin}${firstProfileRangePath}`, "synthetic-session-a")
      if (firstProfileRange.status !== 206 || !firstProfileRange.body.equals(directRangeBytes) ||
          firstProfileRange.body.toString("latin1").includes(profileA.token)) {
        throw new Error("Owned active profile did not receive the selected Jellyfin Range bytes safely")
      }
      const outsiderRange = await localRequest(`${privateOrigin}/test-only/private-media/${profileOneId}/${encodeURIComponent(movieA.id)}`, "synthetic-session-outsider")
      if (outsiderRange.status !== 403 || forwardedRanges !== publicBaseline + 1) throw new Error("Production profile ownership guard allowed a foreign Range request")

      activeProfileBySession.set(sessionA.id, profileTwoId)
      const staleAfterSwitch = await localRequest(`${privateOrigin}${firstProfileRangePath}`, "synthetic-session-a")
      if (staleAfterSwitch.status !== 403 || forwardedRanges !== publicBaseline + 1) {
        throw new Error("A stale profile-A Range request survived the active-profile switch")
      }
      const secondProfilePath = `/test-only/private-media/${profileTwoId}/${encodeURIComponent(movieA.id)}`
      const secondProfileRange = await localRequest(`${privateOrigin}${secondProfilePath}`, "synthetic-session-a")
      if (secondProfileRange.status !== 206 || !secondProfileRange.body.equals(directRangeBytes) ||
          secondProfileRange.body.toString("latin1").includes(secondOwnerGrant.token)) {
        throw new Error("Switched profile B did not receive its own authorized Range bytes")
      }
      console.log("PASS: production auth/profile guards accepted the cookie-backed owner, checked real Postgres profile ownership, and denied a foreign account; test-only active-profile binding rejected stale Range after switch.")

      const logoutPath = `/test-only/private-media/${profileTwoId}/${encodeURIComponent(movieA.id)}`
      const beforeLogout = await localRequest(`${privateOrigin}${logoutPath}`, "synthetic-session-logout")
      if (beforeLogout.status !== 206) throw new Error("A separate authenticated profile-B session could not read its fixture")
      sessions.delete("synthetic-session-logout")
      const afterLogout = await localRequest(`${privateOrigin}${logoutPath}`, "synthetic-session-logout")
      if (afterLogout.status !== 401 || forwardedRanges !== publicBaseline + 3) {
        throw new Error("A later Range request was forwarded after logout")
      }

      const beforeRevocation = await localRequest(`${privateOrigin}${logoutPath}`, "synthetic-session-revocation")
      if (beforeRevocation.status !== 206) throw new Error("The revocation fixture session could not read its profile")
      profileGrants.delete(profileTwoId)
      const afterRevocation = await localRequest(`${privateOrigin}${logoutPath}`, "synthetic-session-revocation")
      if (afterRevocation.status !== 401 || forwardedRanges !== publicBaseline + 4) {
        throw new Error("A later Range request was forwarded after profile-grant revocation")
      }
      // The authenticated browser resume phase reuses this disposable profile.
      // Restore the test-only grant after proving revocation was enforced.
      profileGrants.set(profileTwoId, { userId: secondOwnerGrant.id, accessToken: secondOwnerGrant.token })

      console.log("PASS: logout and profile-grant revocation denied subsequent Range requests without another Jellyfin call.")

      // Exercise Better Auth's actual handler and signed session cookie over
      // disposable HTTPS, then use that cookie with the production auth and
      // profile-ownership guards on a test-only fixed-item Range route.
      const authPort = await reserveLoopbackPort()
      const authOrigin = `https://127.0.0.1:${authPort}`
      const privateUiOrigin = authOrigin
      const actualAuthConfig: Config = {
        databaseUrl: postgresContainer!.getConnectionUri(),
        authSecret: randomBytes(32).toString("base64url"),
        authUrl: authOrigin,
        addonEncryptionKey: randomBytes(32),
        webOrigin: privateUiOrigin,
        port: authPort,
        bootstrapMode: "manual",
        trustProxy: false,
      }
      const actualAuth = createAuth(
        progressDatabase.db,
        actualAuthConfig,
        DEFAULT_AUTH_SETTINGS,
        { hasExistingUsers: true },
      )
      const loginPassword = randomBytes(24).toString("base64url")
      const loginPasswordHash = await hashPassword(loginPassword)
      await progressDatabase.db.insert(accounts).values({
        id: randomUUID(),
        accountId: ownerId,
        providerId: "credential",
        userId: ownerId,
        password: loginPasswordHash,
      })

      let actualAuthForwarded = 0
      let actualAuthRangeRequests = 0
      const privatePlayback = new PrivateJellyfinPlaybackAdapter({
        jellyfinOrigin: baseUrl,
        libraryId: folderA,
        grantForProfile: async (profileId) => profileGrants.get(profileId) ?? null,
        isAuthorizedSessionProfile: async (sessionId, userId, profileId) =>
          userId === ownerId && activeProfileBySession.get(sessionId) === profileId,
        fetchImpl: async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input))
          if (url.pathname.endsWith("/stream") && init?.method === "GET") {
            actualAuthForwarded += 1
            if (new Headers(init.headers).has("range")) actualAuthRangeRequests += 1
          }
          const response = await fetch(input, init)
          if (url.pathname.endsWith("/PlaybackInfo")) {
            const info = await response.clone().json().catch(() => undefined) as { MediaSources?: Array<{ Container?: unknown; SupportsDirectPlay?: unknown; MediaStreams?: Array<{ Type?: unknown; Codec?: unknown }> }> } | undefined
            const sources = (info?.MediaSources ?? []).map((source) => ({
              container: typeof source.Container === "string" ? source.Container : "missing",
              directPlay: source.SupportsDirectPlay === true,
              tracks: (source.MediaStreams ?? []).map((track) => [String(track.Type ?? ""), String(track.Codec ?? "")]),
            }))
            console.log(`Synthetic PlaybackInfo metadata: ${JSON.stringify(sources)}`)
          }
          if (url.pathname.endsWith("/Items") && url.searchParams.get("ParentId") === folderA) {
            const items = await response.clone().json().catch(() => undefined) as { Items?: Array<{ Id?: unknown; Type?: unknown; Container?: unknown; MediaStreams?: Array<{ Type?: unknown; Codec?: unknown }> }> } | undefined
            const item = items?.Items?.find((candidate) => candidate.Id === movieA.id.slice("jellyfin:".length))
            if (item) {
              const tracks = (item.MediaStreams ?? []).map((track) => [String(track.Type ?? ""), String(track.Codec ?? "")])
              console.log(`Synthetic library metadata: container=${String(item.Container ?? "missing")}; tracks=${JSON.stringify(tracks)}`)
            }
          }
          return response
        },
      })
      const usePrivateAppComposition = process.env.STREAMSPACE_PRIVATE_JELLYFIN_UI_SMOKE === "1"
      if (usePrivateAppComposition && process.env.STREAMSPACE_PRIVATE_INGRESS_SMOKE !== "1") {
        throw new Error("The production-built private Library UI requires the explicit disposable private-ingress mode.")
      }
      const actualAuthOrigin = `https://127.0.0.1:${authPort}`
      const configureAuthEntry = async (privateApp: FastifyInstance, registerSensible: boolean) => {
        if (registerSensible) await privateApp.register(sensible)
        privateApp.get("/test-only/browser-session", async (_request, reply) =>
          reply.header("cache-control", "no-store").type("text/html").send(
            '<!doctype html><meta charset="utf-8"><title>Disposable auth media test</title><video playsinline controls></video>',
          ),
        )
        privateApp.post("/test-only/active-profile/:profileId", async (request, reply) => {
          const user = await requireUser(request, reply, actualAuth)
          if (!user) return
          const { profileId } = request.params as { profileId: string }
          if (!(await canAccessProfile(progressDatabase!.db, user.id, profileId))) return reply.forbidden()
          if (!user.sessionId) return reply.unauthorized()
          activeProfileBySession.set(user.sessionId, profileId)
          return reply.code(204).send()
        })
        const browserLibrary = new JellyfinLibraryAdapter(
          baseUrl,
          folderA,
          async (profileId) => profileGrants.get(profileId) ?? null,
        )
        registerJellyfinRoutes(privateApp, {
          auth: actualAuth,
          db: progressDatabase.db,
          jellyfin: browserLibrary,
        } as RouteContext)
        privateApp.all("/api/auth/*", async (request, reply) => {
          const headers = fromNodeHeaders(request.headers)
          const hasBody = !["GET", "HEAD"].includes(request.method)
          const body = hasBody
            ? Buffer.isBuffer(request.body)
              ? request.body.toString("utf8")
              : typeof request.body === "string"
                ? request.body
                : JSON.stringify(request.body)
            : undefined
          const response = await actualAuth.handler(
            new Request(new URL(request.url, authOrigin), {
              method: request.method,
              headers,
              body,
            }),
          )
          reply.code(response.status)
          response.headers.forEach((value, name) => {
            if (name !== "set-cookie") reply.header(name, value)
          })
          const cookies = response.headers.getSetCookie()
          if (cookies.length > 0) reply.header("set-cookie", cookies)
          return reply.send(Buffer.from(await response.arrayBuffer()))
        })

        registerPrivateJellyfinPlaybackRoutes(privateApp, {
          auth: actualAuth,
          db: progressDatabase.db,
          playback: privatePlayback,
        })
        if (process.env.STREAMSPACE_PRIVATE_JELLYFIN_UI_SMOKE === "1") {
          const distDirectory = join(fileURLToPath(new URL("../../..", import.meta.url)), "apps/web/dist")
          const pagePath = join(distDirectory, "dev/private-jellyfin-library-smoke.html")
          let pageHtml: Buffer
          try {
            pageHtml = await readFile(pagePath)
          } catch {
            throw new Error("The production-built private Library page is missing; run the opted-in web asset build first.")
          }
          privateApp.get("/dev/private-jellyfin-library-smoke.html", async (_request, reply) =>
            reply.header("cache-control", "no-store").type("text/html").send(pageHtml),
          )
          privateApp.get("/assets/*", async (request, reply) => {
            const asset = (request.params as { "*": string })["*"]
            if (!asset || !/^[A-Za-z0-9._/-]+$/.test(asset) || asset.split("/").includes("..")) {
              return reply.notFound()
            }
            let body: Buffer
            try {
              body = await readFile(join(distDirectory, "assets", asset))
            } catch {
              return reply.notFound()
            }
            const contentType = asset.endsWith(".js")
              ? "text/javascript; charset=utf-8"
              : asset.endsWith(".css")
                ? "text/css; charset=utf-8"
                : asset.endsWith(".svg")
                  ? "image/svg+xml"
                  : asset.endsWith(".woff2")
                    ? "font/woff2"
                    : "application/octet-stream"
            return reply.header("cache-control", "no-store").type(contentType).send(body)
          })
        }

      }

      if (usePrivateAppComposition) {
        const privateApp = await startPrivateIngress(
          {
            STREAMSPACE_PRIVATE_INGRESS_HOST: "127.0.0.1",
            STREAMSPACE_PRIVATE_INGRESS_PORT: String(authPort),
          },
          {
            auth: actualAuth,
            authSettings: DEFAULT_AUTH_SETTINGS,
            config: actualAuthConfig,
            db: progressDatabase.db,
          } as RouteContext,
          (entry) => configureAuthEntry(entry, false),
          { https: { key: privateKey, cert: privateCert } },
        )
        if (!privateApp) throw new Error("The opt-in private Library listener did not start.")
        actualAuthEntry = privateApp
      } else {
        actualAuthEntry = Fastify({ https: { key: privateKey, cert: privateCert }, trustProxy: false })
        await configureAuthEntry(actualAuthEntry, true)
        await actualAuthEntry.listen({ port: authPort, host: "127.0.0.1" })
      }
      let ready = false
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const status = await run("curl", [
          "--silent", "--show-error", "--max-time", "2", "--cacert", privateCertPath,
          "--output", "/dev/null", "--write-out", "%{http_code}",
          `${privateUiOrigin}/dev/private-jellyfin-library-smoke.html?profileId=${profileOneId}`,
        ], { quiet: true }).catch(() => "")
        if (status === "200") {
          ready = true
          break
        }
        await delay(500)
      }
      if (!ready) throw new Error("The isolated private Library entry did not become available over loopback HTTPS.")

      function actualAuthRequest(
        path: string,
        method: string,
        payload?: Record<string, unknown>,
        cookie?: string,
        range?: string,
      ): Promise<LocalResponse> {
        return new Promise((resolve, reject) => {
          const body = payload ? Buffer.from(JSON.stringify(payload)) : undefined
          const request = httpsRequest(new URL(path, actualAuthOrigin), {
            method,
            ca: privateCert,
            headers: {
              origin: privateUiOrigin,
              ...(body ? { "content-type": "application/json", "content-length": String(body.length) } : {}),
              ...(cookie ? { cookie } : {}),
              ...(range ? { range } : {}),
            },
          }, (response) => {
            const chunks: Buffer[] = []
            response.on("data", (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
            response.on("end", () => resolve({
              status: response.statusCode ?? 0,
              headers: response.headers as LocalResponse["headers"],
              body: Buffer.concat(chunks),
            }))
          })
          request.on("error", reject)
          if (body) request.write(body)
          request.end()
        })
      }

      const signIn = await actualAuthRequest("/api/auth/sign-in/email", "POST", {
        email: "private-ingress-owner@example.test",
        password: loginPassword,
      })
      const cookieHeaders = signIn.headers["set-cookie"]
      const setCookies = Array.isArray(cookieHeaders) ? cookieHeaders : cookieHeaders ? [cookieHeaders] : []
      const sessionCookie = setCookies.find((value) => value.includes("session_token="))
      const cookiePair = sessionCookie?.split(";", 1)[0]
      if (
        signIn.status !== 200 ||
        !cookiePair ||
        !/;\s*HttpOnly/i.test(sessionCookie ?? "") ||
        !/;\s*Secure/i.test(sessionCookie ?? "") ||
        !/;\s*SameSite=Lax/i.test(sessionCookie ?? "")
      ) {
        const flags = ["HttpOnly", "Secure", "SameSite=Lax"].filter((flag) => (sessionCookie ?? "").toLowerCase().includes(flag.toLowerCase())).join(",")
        throw new Error(`Better Auth sign-in cookie check failed (HTTP ${signIn.status}, cookies ${setCookies.length}, flags ${flags || "none"})`)
      }
      const sessionResponse = await actualAuthRequest("/api/auth/get-session", "GET", undefined, cookiePair)
      if (sessionResponse.status !== 200 || !sessionResponse.body.toString().includes(ownerId)) {
        throw new Error("Real Better Auth session cookie did not resolve to its disposable user")
      }
      const resolvedSession = await actualAuth.api.getSession({ headers: new Headers({ cookie: cookiePair }) })
      if (!resolvedSession?.session?.id || resolvedSession.user.id !== ownerId) {
        throw new Error("Better Auth did not resolve the actual HTTPS cookie to the seeded user")
      }
      activeProfileBySession.set(resolvedSession.session.id, profileOneId)

      const actualRange = await actualAuthRequest(
        `/private/jellyfin/${profileOneId}/${encodeURIComponent(movieA.id)}`,
        "GET",
        undefined,
        cookiePair,
        "bytes=0-1023",
      )
      if (
        actualRange.status !== 206 ||
        !actualRange.body.equals(directRangeBytes) ||
        actualRange.body.toString("latin1").includes(profileA.token)
      ) {
        let responseState = "none"
        try {
          const parsed = JSON.parse(actualRange.body.toString("utf8")) as { state?: unknown; message?: unknown }
          if (typeof parsed.state === "string") responseState = parsed.state
          else if (typeof parsed.message === "string") responseState = parsed.message.slice(0, 100)
        } catch {}
        throw new Error(
          `Private playback Range check failed (HTTP ${actualRange.status}; bytes ${actualRange.body.length}; content-range ${actualRange.headers["content-range"] ? "present" : "missing"}; response state ${responseState}; matched fixture ${actualRange.body.equals(directRangeBytes)}).`,
        )
      }
      const wrongActiveProfile = await actualAuthRequest(
        `/private/jellyfin/${profileTwoId}/${encodeURIComponent(movieA.id)}`,
        "GET",
        undefined,
        cookiePair,
        "bytes=0-1023",
      )
      if (wrongActiveProfile.status !== 403 || actualAuthForwarded !== 1) {
        throw new Error("The new private route allowed a different profile before it was selected")
      }
      const restoredGrant = profileGrants.get(profileOneId)
      profileGrants.delete(profileOneId)
      const revokedGrantRange = await actualAuthRequest(
        `/private/jellyfin/${profileOneId}/${encodeURIComponent(movieA.id)}`,
        "GET",
        undefined,
        cookiePair,
        "bytes=0-1023",
      )
      if (revokedGrantRange.status !== 401 || actualAuthForwarded !== 1) {
        throw new Error("The new private route forwarded a Range after the profile grant was revoked")
      }
      const revokedProgress = await actualAuthRequest(
        `/private/jellyfin/${profileOneId}/${encodeURIComponent(movieA.id)}/progress`,
        "PUT",
        {
          name: movieA.name,
          positionMs: 8_000,
          durationMs: 30_000,
          checkpointSessionId: "revoked-grant-check",
          checkpointSequence: 1,
          checkpointUpdatedAt: new Date().toISOString(),
        },
        cookiePair,
      )
      if (revokedProgress.status !== 401 || actualAuthForwarded !== 1) {
        throw new Error("The private progress route accepted a write after the profile grant was revoked")
      }
      if (restoredGrant) profileGrants.set(profileOneId, restoredGrant)
      console.log("PASS: the component denied an unselected profile and a revoked grant before forwarding media.")

      const publicActualRange = await localRequest(
        `https://127.0.0.1:${new URL(publicOrigin).port}/private/jellyfin/${profileOneId}/${encodeURIComponent(movieA.id)}`,
        cookiePair,
      )
      if (publicActualRange.status !== 404 || actualAuthForwarded !== 1) {
        throw new Error("The public test entry exposed or forwarded a real-session Range request")
      }

      const signOut = await actualAuthRequest("/api/auth/sign-out", "POST", {}, cookiePair)
      const clearedCookies = signOut.headers["set-cookie"]
      const signOutSetCookies = Array.isArray(clearedCookies) ? clearedCookies : clearedCookies ? [clearedCookies] : []
      if (
        signOut.status !== 200 ||
        !signOutSetCookies.some((value) => value.includes("session_token=") && /max-age=0|expires=/i.test(value))
      ) {
        const cookieMeta = signOutSetCookies.map((value) => `${value.split("=", 1)[0]}:${/max-age=0|expires=/i.test(value) ? "expired" : "not-expired"}`).join(",")
        throw new Error(`Better Auth sign-out cookie check failed (HTTP ${signOut.status}, cookies ${signOutSetCookies.length}, metadata ${cookieMeta || "none"})`)
      }
      const rangeAfterSignOut = await actualAuthRequest(
        `/private/jellyfin/${profileOneId}/${encodeURIComponent(movieA.id)}`,
        "GET",
        undefined,
        cookiePair,
        "bytes=0-1023",
      )
      if (rangeAfterSignOut.status !== 401 || actualAuthForwarded !== 1) {
        throw new Error("A real Better Auth session cookie remained usable for Range after sign-out")
      }
      console.log("PASS: real Better Auth HTTPS sign-in issued a Secure/HttpOnly/SameSite cookie; the real cookie authorized a fixed synthetic Jellyfin Range, and sign-out expired it and denied a later request.")

      const browserForwardedBaseline = actualAuthForwarded
      const browserRangeBaseline = actualAuthRangeRequests
      await runWithInheritedOutput(
        process.execPath,
        [fileURLToPath(new URL("./jellyfin-auth-browser-smoke.mjs", import.meta.url))],
        {
          ...process.env,
          STREAMSPACE_AUTH_BROWSER_ORIGIN: privateUiOrigin,
          STREAMSPACE_AUTH_BROWSER_USE_LIBRARY_UI: process.env.STREAMSPACE_PRIVATE_JELLYFIN_UI_SMOKE === "1" ? "1" : "0",
          STREAMSPACE_AUTH_BROWSER_EMAIL: "private-ingress-owner@example.test",
          STREAMSPACE_AUTH_BROWSER_PASSWORD: loginPassword,
          STREAMSPACE_AUTH_BROWSER_PROFILE_ID: profileOneId,
          STREAMSPACE_AUTH_BROWSER_ITEM_ID: movieA.id,
          STREAMSPACE_AUTH_BROWSER_SECOND_PROFILE_ID: profileTwoId,
        },
      )
      if (actualAuthForwarded <= browserForwardedBaseline || actualAuthRangeRequests <= browserRangeBaseline) {
        throw new Error("Chromium did not load Jellyfin fixture bytes with a Range request through the authenticated test route")
      }
      if (process.env.STREAMSPACE_PRIVATE_JELLYFIN_UI_SMOKE === "1") {
        try {
          await runWithInheritedOutput(
            process.execPath,
            [fileURLToPath(new URL("./jellyfin-auth-playwright-webkit-smoke.cjs", import.meta.url))],
            {
              ...process.env,
              STREAMSPACE_AUTH_BROWSER_ORIGIN: privateUiOrigin,
              STREAMSPACE_AUTH_BROWSER_EMAIL: "private-ingress-owner@example.test",
              STREAMSPACE_AUTH_BROWSER_PASSWORD: loginPassword,
              STREAMSPACE_AUTH_BROWSER_PROFILE_ID: profileOneId,
              STREAMSPACE_AUTH_BROWSER_ITEM_ID: movieA.id,
            },
          )
        } catch (error) {
          if (!(error instanceof Error) || !error.message.endsWith("code 2")) throw error
          console.log("::warning::WebKit playback was not verified because the runner reported a WebKit runtime or H.264/AAC decoder limitation; see the preceding exact runner limitation.")
        }
      }
    } finally {
      await privateEntry.close().catch(() => undefined)
      await publicEntry.close().catch(() => undefined)
    }
  }

  if (process.env.STREAMSPACE_JELLYFIN_BROWSER_SMOKE === "1") {
    console.log("Starting the actual Streamspace web player against the same generated Jellyfin fixture.")
    postgresContainer = await new PostgreSqlContainer("postgres:16-alpine").start()
    progressDatabase = createDatabase(postgresContainer.getConnectionUri())
    await migrate(progressDatabase.db, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname })

    const householdId = randomUUID()
    const ownerId = "streamspace-jellyfin-browser-smoke-owner"
    await progressDatabase.db.insert(users).values({
      id: ownerId,
      name: "Jellyfin Browser Smoke Owner",
      email: "jellyfin-browser-smoke@example.test",
      role: "owner",
    })
    await progressDatabase.db.insert(households).values({ id: householdId, name: "Disposable Browser Smoke" })
    await progressDatabase.db.insert(householdMembers).values({ householdId, userId: ownerId, role: "owner" })
    await progressDatabase.db.insert(profiles).values([
      { id: profileOneId, householdId, name: "Fixture Profile" },
      { id: profileTwoId, householdId, name: "Fixture Profile Two" },
      { id: profileThreeId, householdId, name: "Unlinked Fixture Profile" },
    ])

    const auth = {
      api: {
        getSession: async ({ headers }: { headers: Headers }) => {
          if (headers.get("authorization") !== `Bearer ${progressApiToken}`) return null
          return {
            user: { id: ownerId, email: "jellyfin-browser-smoke@example.test" },
            session: { id: "jellyfin-browser-smoke-session", createdAt: new Date() },
          }
        },
      },
    } as unknown as Auth
    progressServer = Fastify()
    await progressServer.register(sensible)
    const routeContext = { auth, db: progressDatabase.db } as RouteContext
    registerProgressSyncRoutes(progressServer, routeContext)
    registerProgressRoutes(progressServer, routeContext)
    const routeGrants = new Map([
      [profileOneId, { userId: profileA.id, accessToken: profileA.token }],
      [profileTwoId, { userId: profileB.id, accessToken: profileB.token }],
    ])
    const jellyfinForProfile = new JellyfinLibraryAdapter(
      baseUrl,
      folderA,
      async (profileId) => routeGrants.get(profileId) ?? null,
    )
    registerJellyfinRoutes(progressServer, {
      auth,
      db: progressDatabase.db,
      jellyfin: jellyfinForProfile,
    } as RouteContext)
    const progressApiUrl = await progressServer.listen({ port: 0, host: "127.0.0.1" })

    async function getJellyfinLibrary(profileId: string): Promise<Response> {
      return fetch(`${progressApiUrl}/v1/profiles/${encodeURIComponent(profileId)}/jellyfin/library`, {
        headers: { authorization: `Bearer ${progressApiToken}` },
        signal: AbortSignal.timeout(12_000),
      })
    }
    const mapped = await getJellyfinLibrary(profileOneId)
    if (mapped.status !== 200) throw new Error(`Mapped Streamspace profile could not browse Jellyfin (${mapped.status})`)
    const mappedBody = await mapped.json() as { state?: string; items?: Array<{ name?: string }> }
    if (mappedBody.state !== "ready" || !mappedBody.items?.some((item) => item.name === movieA.name)) {
      throw new Error("Mapped Streamspace profile did not receive the generated Jellyfin title")
    }
    if (JSON.stringify(mappedBody).includes(profileA.token)) throw new Error("Jellyfin credential leaked in the profile library response")
    const unlinked = await getJellyfinLibrary(profileThreeId)
    if (unlinked.status !== 200 || (await unlinked.json()).state !== "profile-unlinked") {
      throw new Error("Unmapped Streamspace profile did not receive the unlinked state")
    }
    console.log("PASS: authenticated mapped Streamspace profile browsed the generated Jellyfin title; an unmapped profile received no library items.")

    await run("docker", ["stop", container], { quiet: true })
    const unavailable = await getJellyfinLibrary(profileOneId)
    if (unavailable.status !== 502 || (await unavailable.json()).message !== "Jellyfin library is unavailable") {
      throw new Error(`Jellyfin outage did not fail with the safe profile-library response (${unavailable.status})`)
    }
    await run("docker", ["start", container], { quiet: true })
    for (let attempt = 0; attempt < 90; attempt += 1) {
      const response = await fetch(`${baseUrl}/System/Info/Public`, { signal: AbortSignal.timeout(1_000) }).catch(() => undefined)
      if (response?.ok) break
      if (attempt === 89) throw new Error("Jellyfin did not recover after its disposable container restarted")
      await delay(1_000)
    }
    let recovered = false
    let recoveryStatus = "no response"
    let recoveryState = "unknown"
    const recoveryDeadline = Date.now() + 30_000
    while (Date.now() < recoveryDeadline) {
      const response = await getJellyfinLibrary(profileOneId).catch(() => undefined)
      if (response) {
        recoveryStatus = String(response.status)
        const body = await response.json().catch(() => undefined) as { state?: string; items?: Array<{ name?: string }> } | undefined
        recoveryState = body?.state ?? "no state"
        if (response.status === 200 && body?.items?.some((item) => item.name === movieA.name)) {
          recovered = true
          break
        }
      }
      await delay(1_000)
    }
    if (!recovered) {
      throw new Error(`Authenticated Jellyfin library did not recover after restart (HTTP ${recoveryStatus}, state ${recoveryState})`)
    }
    console.log("PASS: authenticated library returned the generic unavailable state during container loss and recovered after restart.")

    if (process.env.STREAMSPACE_PRIVATE_ROOT_APP_SMOKE === "1") {
      const sharedLibraryProfile = await createRestrictedUser("streamspace-root-app-profile-two", folderA)
      await runPrivateRootAppSmoke({
        db: progressDatabase.db,
        databaseUrl: postgresContainer.getConnectionUri(),
        profileOneId,
        profileTwoId,
        ownerId,
        email: "jellyfin-browser-smoke@example.test",
        jellyfinOrigin: baseUrl,
        jellyfinLibraryId: folderA,
        profileOneGrant: { userId: profileA.id, accessToken: profileA.token },
        profileTwoGrant: { userId: sharedLibraryProfile.id, accessToken: sharedLibraryProfile.token },
        itemId: movieA.id.slice("jellyfin:".length),
      })
    } else {
      await runWithInheritedOutput(
        process.execPath,
        [fileURLToPath(new URL("../../web/scripts/playback-browser-smoke.mjs", import.meta.url))],
        {
          ...process.env,
          STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_BRIDGE: "1",
          STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_BASE_URL: baseUrl,
          STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_ITEM_ID: movieA.id.slice("jellyfin:".length),
          STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_MEDIA_SOURCE_ID: mediaSourceId,
          STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_ACCESS_TOKEN: profileA.token,
          STREAMSPACE_PLAYBACK_SMOKE_PROGRESS_API_URL: progressApiUrl,
          STREAMSPACE_PLAYBACK_SMOKE_PROGRESS_API_TOKEN: progressApiToken,
          STREAMSPACE_PLAYBACK_SMOKE_PROFILE_ONE_ID: profileOneId,
          STREAMSPACE_PLAYBACK_SMOKE_PROFILE_TWO_ID: profileTwoId,
        },
      )

      const savedProgress = await progressDatabase.db.select().from(watchProgress)
      const firstProfilePosition = savedProgress.find((row) => row.profileId === profileOneId && row.videoId === "local-playback-smoke-episode")?.positionMs
      const secondProfilePosition = savedProgress.find((row) => row.profileId === profileTwoId && row.videoId === "local-playback-smoke-episode")?.positionMs
      if (
        firstProfilePosition === undefined || firstProfilePosition < 7_000 || firstProfilePosition > 10_000 ||
        secondProfilePosition === undefined || secondProfilePosition < 16_000 || secondProfilePosition > 20_000 ||
        secondProfilePosition - firstProfilePosition < 5_000
      ) {
        throw new Error("PostgreSQL did not retain distinct browser playback positions for both disposable profiles")
      }
      console.log(`PASS PostgreSQL resume: two authorized fixture profiles retained separate checkpoints (${Math.round(firstProfilePosition / 1000)}s and ${Math.round(secondProfilePosition / 1000)}s) after browser reload.`)
    }
  }
} finally {
  await cleanup()
}
