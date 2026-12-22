import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, mkdir, rm, copyFile, writeFile, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawn } from "node:child_process"
import { createServer as createNetServer } from "node:net"
import { setTimeout as delay } from "node:timers/promises"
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
import { registerJellyfinRoutes } from "../src/route-modules/jellyfin-routes.js"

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
let browseAuthServer: FastifyInstance | undefined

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
  if (!address || typeof address === "string") throw new Error("Could not reserve a disposable auth port")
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
      else reject(new Error("The isolated Streamspace browser playback smoke failed"))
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
  await browseAuthServer?.close().catch(() => undefined)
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
  const unmappedItems = await adapterA.listMovies("profile-unmapped")
  if (unmappedItems !== null) throw new Error("An unmapped Streamspace profile received Jellyfin library items")
  console.log("PASS: an unmapped Streamspace profile received no Jellyfin items.")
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
  await range.body?.cancel()
  console.log("PASS: authenticated media request returned HTTP 206 for a bounded byte range")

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

  if (process.env.STREAMSPACE_JELLYFIN_REACT_LIBRARY_SMOKE === "1") {
    console.log("Starting the production-built browse-only React Library with real Better Auth and the disposable Jellyfin service.")
    postgresContainer = await new PostgreSqlContainer("postgres:16-alpine").start()
    progressDatabase = createDatabase(postgresContainer.getConnectionUri())
    await migrate(progressDatabase.db, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname })

    const ownerId = randomUUID()
    const outsiderId = randomUUID()
    const ownerHouseholdId = randomUUID()
    const outsiderHouseholdId = randomUUID()
    const ownerEmail = "browse-smoke-owner@example.test"
    const outsiderEmail = "browse-smoke-outsider@example.test"
    const ownerPassword = randomBytes(24).toString("base64url")
    const outsiderPassword = randomBytes(24).toString("base64url")
    await progressDatabase.db.insert(users).values([
      { id: ownerId, name: "Browse Smoke Owner", email: ownerEmail, role: "owner" },
      { id: outsiderId, name: "Browse Smoke Outsider", email: outsiderEmail, role: "member" },
    ])
    await progressDatabase.db.insert(households).values([
      { id: ownerHouseholdId, name: "Browse Smoke Owner Household" },
      { id: outsiderHouseholdId, name: "Browse Smoke Outsider Household" },
    ])
    await progressDatabase.db.insert(householdMembers).values([
      { householdId: ownerHouseholdId, userId: ownerId, role: "owner" },
      { householdId: outsiderHouseholdId, userId: outsiderId, role: "owner" },
    ])
    await progressDatabase.db.insert(profiles).values([
      { id: profileOneId, householdId: ownerHouseholdId, name: "Mapped Fixture Profile" },
      { id: profileThreeId, householdId: ownerHouseholdId, name: "Unlinked Fixture Profile" },
      { id: profileTwoId, householdId: outsiderHouseholdId, name: "Foreign Fixture Profile" },
    ])
    await progressDatabase.db.insert(accounts).values([
      {
        id: randomUUID(),
        accountId: ownerId,
        providerId: "credential",
        userId: ownerId,
        password: await hashPassword(ownerPassword),
      },
      {
        id: randomUUID(),
        accountId: outsiderId,
        providerId: "credential",
        userId: outsiderId,
        password: await hashPassword(outsiderPassword),
      },
    ])

    const authPort = await reserveLoopbackPort()
    const authOrigin = `https://127.0.0.1:${authPort}`
    const authConfig: Config = {
      databaseUrl: postgresContainer.getConnectionUri(),
      authSecret: randomBytes(32).toString("base64url"),
      authUrl: authOrigin,
      addonEncryptionKey: randomBytes(32),
      webOrigin: authOrigin,
      port: authPort,
      bootstrapMode: "manual",
      trustProxy: false,
    }
    const auth = createAuth(progressDatabase.db, authConfig, DEFAULT_AUTH_SETTINGS, { hasExistingUsers: true })
    const privateKeyPath = join(directory, "browse-auth.key")
    const privateCertPath = join(directory, "browse-auth.crt")
    await run("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", privateKeyPath, "-out", privateCertPath, "-days", "1",
      "-subj", "/CN=127.0.0.1",
      "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost",
    ], { quiet: true })
    const privateKey = await readFile(privateKeyPath)
    const privateCert = await readFile(privateCertPath)

    browseAuthServer = Fastify({ https: { key: privateKey, cert: privateCert } })
    await browseAuthServer.register(sensible)
    const profileAdapter = new JellyfinLibraryAdapter(
      baseUrl,
      folderA,
      async (profileId) => profileId === profileOneId
        ? { userId: profileA.id, accessToken: profileA.token }
        : null,
    )
    registerJellyfinRoutes(browseAuthServer, {
      auth,
      db: progressDatabase.db,
      jellyfin: profileAdapter,
    } as RouteContext)

    const distDirectory = join(fileURLToPath(new URL("../../web/dist/", import.meta.url)))
    async function serveBuiltAsset(assetPath: string, reply: any) {
      if (!assetPath || !/^[A-Za-z0-9._/-]+$/.test(assetPath) || assetPath.split("/").includes("..")) {
        return reply.notFound()
      }
      let body: Buffer
      try {
        body = await readFile(join(distDirectory, assetPath))
      } catch {
        return reply.notFound()
      }
      const contentType = assetPath.endsWith(".js")
        ? "text/javascript; charset=utf-8"
        : assetPath.endsWith(".css")
          ? "text/css; charset=utf-8"
          : assetPath.endsWith(".html")
            ? "text/html; charset=utf-8"
            : assetPath.endsWith(".svg")
              ? "image/svg+xml"
              : assetPath.endsWith(".woff2")
                ? "font/woff2"
                : "application/octet-stream"
      return reply.header("cache-control", "no-store").type(contentType).send(body)
    }
    const appHtml = await readFile(join(distDirectory, "index.html"))
    const browseHtml = await readFile(join(distDirectory, "dev/jellyfin-browse-library-smoke.html"))
    browseAuthServer.get("/", async (_request, reply) =>
      reply.header("cache-control", "no-store").type("text/html").send(appHtml))
    browseAuthServer.get("/dev/jellyfin-browse-library-smoke.html", async (_request, reply) =>
      reply.header("cache-control", "no-store").type("text/html").send(browseHtml))
    browseAuthServer.get("/assets/*", async (request, reply) =>
      serveBuiltAsset((request.params as { "*": string })["*"], reply))

    browseAuthServer.all("/api/auth/*", async (request, reply) => {
      const headers = fromNodeHeaders(request.headers)
      const hasBody = !["GET", "HEAD"].includes(request.method)
      const body = hasBody
        ? Buffer.isBuffer(request.body)
          ? request.body.toString("utf8")
          : typeof request.body === "string"
            ? request.body
            : JSON.stringify(request.body)
        : undefined
      const response = await auth.handler(
        new Request(new URL(request.url, authOrigin), { method: request.method, headers, body }),
      )
      reply.code(response.status)
      response.headers.forEach((value, name) => {
        if (name !== "set-cookie") reply.header(name, value)
      })
      const cookies = response.headers.getSetCookie()
      if (cookies.length > 0) reply.header("set-cookie", cookies)
      return reply.send(Buffer.from(await response.arrayBuffer()))
    })

    const actualOrigin = await browseAuthServer.listen({ port: authPort, host: "127.0.0.1" })
    const rootResponse = await fetch(`${actualOrigin}/`, { signal: AbortSignal.timeout(5_000) }).catch(() => undefined)
    const rootHtml = rootResponse ? await rootResponse.text() : ""
    if (!rootResponse?.ok || !rootHtml.includes('id="root"')) {
      throw new Error(
        `The ordinary production-built Streamspace web entry did not load (HTTP ${rootResponse?.status ?? "no response"}; ${rootHtml.length} HTML bytes; mount ${rootHtml.includes('id="root"') ? "present" : "missing"}).`,
      )
    }
    await runWithInheritedOutput(
      process.execPath,
      [fileURLToPath(new URL("./jellyfin-browse-library-browser-smoke.mjs", import.meta.url))],
      {
        ...process.env,
        STREAMSPACE_BROWSE_AUTH_ORIGIN: actualOrigin,
        STREAMSPACE_BROWSE_AUTH_EMAIL: ownerEmail,
        STREAMSPACE_BROWSE_AUTH_PASSWORD: ownerPassword,
        STREAMSPACE_BROWSE_MAPPED_PROFILE_ID: profileOneId,
        STREAMSPACE_BROWSE_UNLINKED_PROFILE_ID: profileThreeId,
        STREAMSPACE_BROWSE_FOREIGN_PROFILE_ID: profileTwoId,
      },
    )
    console.log("PASS: test-only real-cookie browser loaded the production-built browse-only React Library against the mapped Jellyfin service.")
  }

} finally {
  await cleanup()
}
