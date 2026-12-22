import { randomBytes, randomUUID } from "node:crypto"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { request as httpsRequest } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { eq } from "drizzle-orm"
import Fastify from "fastify"
import { hashPassword, verifyPassword } from "better-auth/crypto"
import { fromNodeHeaders } from "better-auth/node"
import sensible from "@fastify/sensible"
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import { createAuth } from "../src/auth.js"
import type { Config } from "../src/config.js"
import { createDatabase } from "../src/db/index.js"
import { DEFAULT_AUTH_SETTINGS } from "../src/instance-auth.js"
import { accounts, householdMembers, households, profiles, sessions, seerrProfileSessions, users } from "../src/db/schema.js"
import type { RouteContext } from "../src/route-modules/context.js"
import { registerSeerrSessionRoutes } from "../src/route-modules/seerr-session-routes.js"
import { SeerrSessionReadClient } from "../src/seerr/session-client.js"
import { SeerrProfileSessionStore } from "../src/seerr/session-store.js"

interface GrantInput {
  profileId: string
  userId: string
  sessionCookie: string
}

interface Input {
  baseUrl: string
  container: string
  probeContainer: string
  grants: GrantInput[]
}

async function readInput(): Promise<Input> {
  let text = ""
  for await (const chunk of process.stdin) text += String(chunk)
  const input = JSON.parse(text) as Input
  if (
    !input ||
    typeof input.baseUrl !== "string" ||
    !/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(input.baseUrl) ||
    typeof input.container !== "string" ||
    !/^streamspace-seerr-[a-f0-9]{8}$/.test(input.container) ||
    typeof input.probeContainer !== "string" ||
    !/^streamspace-seerr-probe-[a-f0-9]{8}$/.test(input.probeContainer) ||
    !Array.isArray(input.grants) ||
    input.grants.length !== 4
  ) {
    throw new Error("Invalid disposable route-smoke input")
  }
  return input
}

const input = await readInput()
let postgres: StartedPostgreSqlContainer | undefined
let database: ReturnType<typeof createDatabase> | undefined
let tlsDirectory: string | undefined
const apps: Array<Awaited<ReturnType<typeof Fastify>>> = []
const routeFetches: Array<{ path: string; cookie: string | null; status: number | null }> = []
let stage = "PostgreSQL startup"

function docker(action: "stop" | "start"): void {
  execFileSync("docker", [action, input.container], { stdio: "ignore", timeout: 30_000 })
}

async function waitForSeerr(): Promise<void> {
  for (let attempt = 0; attempt < 90; attempt += 1) {
    try {
      const status = execFileSync(
        "docker",
        [
          "exec",
          input.probeContainer,
          "node",
          "-e",
          "fetch('http://seerr:5055/api/v1/status?checkUpdateAvailable=false',{signal:AbortSignal.timeout(1000)}).then(response=>process.stdout.write(String(response.status))).catch(()=>process.exit(2))",
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2_000 },
      )
      if (status.trim() === "200") return
    } catch {
      // Poll only the fixed disposable Seerr endpoint on the private network.
    }
    await delay(1_000)
  }
  throw new Error("Disposable Seerr did not recover after restart")
}

try {
  postgres = await new PostgreSqlContainer("postgres:16-alpine").start()
  stage = "Streamspace database migration and fixture setup"
  database = createDatabase(postgres.getConnectionUri())
  await migrate(database.db, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname })

  const ownerId = "streamspace-jellyfin-browser-smoke-owner"
  const otherOwnerId = "seerr-route-smoke-other-owner"
  const householdId = randomUUID()
  const otherHouseholdId = randomUUID()
  const profileIds = {
    first: input.grants[0]!.profileId,
    second: input.grants[1]!.profileId,
    mismatch: input.grants[2]!.profileId,
    expired: input.grants[3]!.profileId,
    unlinked: randomUUID(),
    outside: randomUUID(),
  }
  tlsDirectory = mkdtempSync(join(tmpdir(), "streamspace-seerr-auth-"))
  const tlsKeyPath = join(tlsDirectory, "auth.key")
  const tlsCertPath = join(tlsDirectory, "auth.crt")
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", tlsKeyPath, "-out", tlsCertPath, "-days", "1",
    "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
  ], { stdio: "ignore" })
  const tlsKey = readFileSync(tlsKeyPath)
  const tlsCert = readFileSync(tlsCertPath)
  const encryptionKey = randomBytes(32)
  const authEmail = "jellyfin-browser-smoke@example.test"
  const authPassword = randomBytes(24).toString("base64url")
  // Match the production reverse-proxy contract and passing Jellyfin auth harness:
  // browser and Better Auth share one public origin while the API listener stays private.
  const authUrl = "https://127.0.0.1:4173"
  const webOrigin = authUrl
  const auth = createAuth(
    database.db,
    {
      databaseUrl: postgres.getConnectionUri(),
      authSecret: randomBytes(32).toString("base64url"),
      authUrl,
      addonEncryptionKey: encryptionKey,
      webOrigin,
      port: 4174,
      bootstrapMode: "manual",
      trustProxy: false,
    } as Config,
    DEFAULT_AUTH_SETTINGS,
    { hasExistingUsers: true },
  )
  stage = "disposable Better Auth credential setup"
  await database.db.insert(users).values([
    { id: ownerId, name: "Disposable Route Owner", email: authEmail, role: "owner" },
    { id: otherOwnerId, name: "Other Route Owner", email: "seerr-route-other@example.test", role: "member" },
  ])
  await database.db.insert(accounts).values({
    id: randomUUID(),
    accountId: ownerId,
    providerId: "credential",
    userId: ownerId,
    password: await hashPassword(authPassword),
  })
  await database.db.insert(households).values([
    { id: householdId, name: "Seerr Route Smoke Household" },
    { id: otherHouseholdId, name: "Other Seerr Route Smoke Household" },
  ])
  await database.db.insert(householdMembers).values([
    { householdId, userId: ownerId, role: "owner" },
    { householdId: otherHouseholdId, userId: otherOwnerId, role: "owner" },
  ])
  await database.db.insert(profiles).values([
    { id: profileIds.first, householdId, name: "First disposable profile" },
    { id: profileIds.second, householdId, name: "Second disposable profile" },
    { id: profileIds.mismatch, householdId, name: "Mismatched disposable profile" },
    { id: profileIds.expired, householdId, name: "Expired disposable profile" },
    { id: profileIds.unlinked, householdId, name: "Unlinked disposable profile" },
    { id: profileIds.outside, householdId: otherHouseholdId, name: "Outside household profile" },
  ])

  stage = "real Seerr session route setup"
  let store = new SeerrProfileSessionStore(database.db, encryptionKey, { enabled: true })
  for (const grant of input.grants) {
    await store.linkProfile(grant.profileId, {
      userId: grant.userId,
      sessionCookie: grant.sessionCookie,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    })
  }
  const storedSessions = await database.db.select().from(seerrProfileSessions)
  if (
    storedSessions.length !== input.grants.length ||
    input.grants.some((grant) =>
      storedSessions.find((row) => row.profileId === grant.profileId)?.sessionCookieEncrypted.includes(grant.sessionCookie),
    )
  ) {
    throw new Error("Seerr session store did not persist only encrypted session values")
  }
  await database.db
    .update(seerrProfileSessions)
    .set({ expiresAt: new Date(Date.now() - 1_000) })
    .where(eq(seerrProfileSessions.profileId, profileIds.expired))

  // Recreate both database pool and store before using the mapped sessions,
  // proving they came from Postgres rather than process memory.
  await database.pool.end()
  database = createDatabase(postgres.getConnectionUri())
  store = new SeerrProfileSessionStore(database.db, encryptionKey, { enabled: true })
  const resolver = store.createResolver()
  const upstreamFetch: typeof fetch = async (request, init) => {
    const url = new URL(String(request))
    const cookie = new Headers(init?.headers).get("cookie")
    if (init?.method !== "GET") throw new Error("Disposable route smoke permits GET only")
    try {
      const raw = execFileSync(
        "docker",
        [
          "exec",
          "-i",
          input.probeContainer,
          "node",
          "-e",
          "let text='';for await(const part of process.stdin)text+=part;const input=JSON.parse(text);fetch(new URL(input.path,'http://seerr:5055'),{headers:{accept:'application/json',...(input.cookie?{cookie:input.cookie}:{})},redirect:'error',signal:AbortSignal.timeout(8000)}).then(async response=>{const body=await response.text();if(body.length>1048576)throw new Error('response too large');process.stdout.write(JSON.stringify({status:response.status,body}))}).catch(()=>{process.stdout.write(JSON.stringify({transportError:true}));process.exitCode=2})",
        ],
        {
          input: JSON.stringify({ path: url.pathname + url.search, cookie }),
          encoding: "utf8",
          timeout: 12_000,
          stdio: ["pipe", "pipe", "ignore"],
        },
      )
      const result = JSON.parse(raw) as { status?: number; body?: string; transportError?: boolean }
      if (result.transportError || typeof result.status !== "number" || typeof result.body !== "string") {
        throw new Error("Disposable Seerr network probe failed")
      }
      routeFetches.push({ path: url.pathname, cookie, status: result.status })
      return new Response(result.body, { status: result.status, headers: { "content-type": "application/json" } })
    } catch {
      routeFetches.push({ path: url.pathname, cookie, status: null })
      throw new Error("Disposable Seerr upstream request failed")
    }
  }
  const client = new SeerrSessionReadClient(input.baseUrl, resolver, upstreamFetch)
  const app = Fastify({ https: { key: tlsKey, cert: tlsCert } })
  await app.register(sensible)
  const inboundRequests: Array<{ url: string; cookie: string | null }> = []
  app.addHook("onRequest", async (request) => {
    inboundRequests.push({ url: request.url, cookie: request.headers.cookie ?? null })
  })
  app.all("/api/auth/*", async (request, reply) => {
    const hasBody = !["GET", "HEAD"].includes(request.method)
    const body = hasBody
      ? Buffer.isBuffer(request.body)
        ? request.body.toString("utf8")
        : typeof request.body === "string"
          ? request.body
          : JSON.stringify(request.body)
      : undefined
    const authHeaders = fromNodeHeaders(request.headers)
    // The disposable API listener uses a random internal port behind Vite;
    // mirror the fixed public test origin that Better Auth validates.
    authHeaders.set("host", new URL(authUrl).host)
    const response = await auth.handler(new Request(new URL(request.url, authUrl), {
      method: request.method,
      headers: authHeaders,
      body,
    }))
    reply.code(response.status)
    response.headers.forEach((value, name) => {
      if (name !== "set-cookie") reply.header(name, value)
    })
    const cookies = response.headers.getSetCookie()
    if (cookies.length > 0) reply.header("set-cookie", cookies)
    return reply.send(Buffer.from(await response.arrayBuffer()))
  })
  registerSeerrSessionRoutes(app, {
    auth,
    db: database.db,
    seerrSessionRead: client,
  } as RouteContext)
  apps.push(app)

  const apiOrigin = await app.listen({ host: "127.0.0.1", port: 4174 })
  const signInBodyBytes = Buffer.from(JSON.stringify({ email: authEmail, password: authPassword }))
  stage = "direct Better Auth sign-in comparison"
  const directSignIn = await auth.handler(new Request(new URL("/api/auth/sign-in/email", authUrl), {
    method: "POST",
    headers: { "content-type": "application/json", origin: webOrigin, host: new URL(authUrl).host },
    body: signInBodyBytes.toString("utf8"),
  }))
  const directCookiePresent = directSignIn.headers.getSetCookie().some((value) =>
    /better-auth\.session_token=/i.test(value),
  )
  if (directSignIn.status !== 200 || !directCookiePresent) {
    const persistedSessions = await database.db.select().from(sessions)
    const seededUser = await database.db.select().from(users).where(eq(users.id, ownerId))
    const seededAccounts = await database.db.select().from(accounts).where(eq(accounts.userId, ownerId))
    const credentialValid = seededAccounts[0]?.password
      ? await verifyPassword({ password: authPassword, hash: seededAccounts[0].password })
      : false
    stage = `Direct Better Auth sign-in HTTP ${directSignIn.status}; cookie name present: ${directCookiePresent}; user row: ${seededUser.length === 1}; credential row: ${seededAccounts.length === 1}; password hash valid: ${credentialValid}; session rows created: ${persistedSessions.length}`
    throw new Error("Disposable direct Better Auth sign-in failed")
  }

  stage = "HTTPS Fastify Better Auth sign-in comparison"
  const signIn = await new Promise<{
    statusCode: number
    headers: Record<string, string | string[] | undefined>
    body: string
  }>((resolve, reject) => {
    const request = httpsRequest(new URL("/api/auth/sign-in/email", apiOrigin), {
      method: "POST",
      ca: tlsCert,
      headers: {
        origin: webOrigin,
        "content-type": "application/json",
        "content-length": String(signInBodyBytes.length),
      },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on("data", (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
      response.on("end", () => resolve({
        statusCode: response.statusCode ?? 0,
        headers: response.headers as Record<string, string | string[] | undefined>,
        body: Buffer.concat(chunks).toString("utf8"),
      }))
    })
    request.on("error", reject)
    request.write(signInBodyBytes)
    request.end()
  })
  const rawCookie = signIn.headers["set-cookie"]
  const cookieHeaders = Array.isArray(rawCookie) ? rawCookie : rawCookie ? [rawCookie] : []
  const sessionCookieHeader = cookieHeaders.find((value) => /better-auth\.session_token=/i.test(value))
  const streamspaceCookie = sessionCookieHeader?.split(";", 1)[0] ?? ""
  const hasSessionCookie = /better-auth\.session_token=/i.test(streamspaceCookie)
  const secureCookieFlagsPresent =
    /;\s*HttpOnly/i.test(sessionCookieHeader ?? "") &&
    /;\s*Secure/i.test(sessionCookieHeader ?? "") &&
    /;\s*SameSite=Lax/i.test(sessionCookieHeader ?? "")
  const signInBody = (() => {
    try {
      return JSON.parse(signIn.body) as { code?: unknown; message?: unknown; error?: unknown }
    } catch {
      return {}
    }
  })()
  const errorText = [signInBody.code, signInBody.message, signInBody.error]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase()
  const errorCategory = /database|postgres|drizzle|query|constraint/.test(errorText)
    ? "database"
    : /origin|csrf|trusted/.test(errorText)
      ? "origin"
      : /session|cookie|crypto/.test(errorText)
        ? "session"
        : /password|credential|invalid|user/.test(errorText)
          ? "validation"
          : "unclassified"
  if (signIn.statusCode !== 200 || !hasSessionCookie || !secureCookieFlagsPresent) {
    stage = `Better Auth sign-in HTTP ${signIn.statusCode}; expected session cookie name present: ${hasSessionCookie}; error category: ${errorCategory}`
    throw new Error("Disposable Better Auth sign-in did not create a browser session cookie")
  }

  const browserRequest = async (profileId: string) => app.inject({
    method: "GET",
    url: `/v1/profiles/${profileId}/seerr/requests`,
    headers: { cookie: streamspaceCookie },
  })
  const browserReadiness = async (profileId: string) => app.inject({
    method: "GET",
    url: `/v1/profiles/${profileId}/seerr/connection`,
    headers: { cookie: streamspaceCookie },
  })
  stage = "persisted profile A and B readiness"
  const readinessA = await browserReadiness(profileIds.first)
  const readinessB = await browserReadiness(profileIds.second)
  if (
    readinessA.statusCode !== 200 ||
    readinessA.json().state !== "ready-for-read" ||
    readinessB.statusCode !== 200 ||
    readinessB.json().state !== "ready-for-read" ||
    readinessA.body.includes(input.grants[0]!.sessionCookie) ||
    readinessB.body.includes(input.grants[1]!.userId)
  ) {
    throw new Error("Persisted Seerr profile readiness was not safely mapped")
  }
  stage = "profile A and B persisted request reads"
  const first = await browserRequest(profileIds.first)
  const second = await browserRequest(profileIds.second)
  for (const [label, response] of [["first", first], ["second", second]] as const) {
    stage = `${label} mapped profile HTTP ${response.statusCode}; upstream ${routeFetches.map(({ path, status }) => `${path.endsWith("/auth/me") ? "identity" : "requests"}=${status ?? "unreachable"}`).join(",")}`
    if (response.statusCode !== 200) throw new Error(`Mapped ${label} profile route returned ${response.statusCode}`)
    const body = response.json() as { state?: string; requests?: unknown[] }
    stage = `${label} mapped profile state ${typeof body.state === "string" ? body.state : "missing"}`
    if (body.state !== "ready-for-read" || !Array.isArray(body.requests)) {
      throw new Error(`Mapped ${label} profile did not receive its own request-list state`)
    }
    if (body.requests.length !== 0) {
      throw new Error("Synthetic Seerr users unexpectedly had request entries")
    }
    const serialized = response.body
    for (const grant of input.grants) {
      if (serialized.includes(grant.sessionCookie) || serialized.includes(grant.userId)) {
        throw new Error("Seerr session material appeared in a Streamspace response")
      }
    }
  }

  stage = "profile mismatch, expiry, unlink, and ownership denial"
  stage = "mismatched Seerr identity"
  const mismatch = await browserRequest(profileIds.mismatch)
  if (mismatch.statusCode !== 200 || mismatch.json().state !== "session-unavailable") {
    throw new Error("Mismatched Seerr identity was not safely denied by the profile route")
  }
  stage = "expired Seerr session"
  const expiredGrant = await resolver(profileIds.expired)
  if (
    !expiredGrant ||
    !(expiredGrant.expiresAt instanceof Date) ||
    expiredGrant.expiresAt.getTime() > Date.now()
  ) {
    throw new Error("Persisted expired session fixture did not survive store recreation")
  }
  const expired = await browserRequest(profileIds.expired)
  const expiredReadiness = await browserReadiness(profileIds.expired)
  const expiredRouteState = expired.json().state
  const expiredReadinessState = expiredReadiness.json().state
  stage = `expired route HTTP ${expired.statusCode} state ${String(expiredRouteState)}; readiness HTTP ${expiredReadiness.statusCode} state ${String(expiredReadinessState)}`
  if (
    expired.statusCode !== 200 ||
    expiredRouteState !== "session-expired" ||
    expiredReadiness.statusCode !== 200 ||
    expiredReadinessState !== "session-expired"
  ) {
    throw new Error("Expired Seerr session was not safely denied")
  }
  stage = "unlinked profile"
  const unlinked = await browserRequest(profileIds.unlinked)
  if (unlinked.statusCode !== 200 || unlinked.json().state !== "profile-unlinked") {
    throw new Error("Unmapped profile did not receive the profile-unlinked state")
  }
  stage = "non-owned profile"
  const outside = await browserRequest(profileIds.outside)
  stage = `non-owned profile HTTP ${outside.statusCode}`
  if (outside.statusCode !== 403) throw new Error("Existing Streamspace profile ownership guard was not enforced")

  stage = "profile-scoped unlink and remaining profile read"
  const unlinkA = await app.inject({
    method: "DELETE",
    url: `/v1/profiles/${profileIds.first}/seerr/connection`,
    headers: { cookie: streamspaceCookie },
  })
  const unlinkedA = await browserRequest(profileIds.first)
  const stillLinkedB = await browserReadiness(profileIds.second)
  const stillReadableB = await browserRequest(profileIds.second)
  if (
    unlinkA.statusCode !== 200 ||
    unlinkA.json().state !== "profile-unlinked" ||
    unlinkedA.json().state !== "profile-unlinked" ||
    stillLinkedB.json().state !== "ready-for-read" ||
    stillReadableB.json().state !== "ready-for-read"
  ) {
    throw new Error("Unlinking one Streamspace profile changed or exposed another mapping")
  }

  if (inboundRequests.some((request) =>
    request.url.includes("userId=") ||
    input.grants.some((grant) => request.cookie?.includes(grant.sessionCookie) || request.cookie?.includes(grant.userId)),
  )) {
    throw new Error("A browser-side Streamspace API request contained a Seerr cookie or upstream user mapping")
  }
  if (routeFetches.some(({ path }) => /user\/\d+\/requests/.test(path))) {
    throw new Error("A profile route put the mapped Seerr identity in an upstream request path")
  }
  const firstCookieUsed = routeFetches.filter((call) => call.cookie === input.grants[0]!.sessionCookie).map((call) => call.path)
  const secondCookieUsed = routeFetches.filter((call) => call.cookie === input.grants[1]!.sessionCookie).map((call) => call.path)
  if (
    firstCookieUsed.length !== 3 ||
    secondCookieUsed.length !== 7 ||
    firstCookieUsed.some((path) => !path.endsWith("/auth/me") && !path.endsWith("/request")) ||
    secondCookieUsed.some((path) => !path.endsWith("/auth/me") && !path.endsWith("/request"))
  ) {
    throw new Error("Each mapped profile did not use its own Seerr session for the verified user and list endpoints")
  }

  if (process.env.STREAMSPACE_SEERR_BROWSER_SMOKE === "1") {
    stage = "real Chromium Add to Library UI against disposable Seerr"
    const apiUrl = new URL(apiOrigin)
    const browserSmoke = spawnSync(
      process.execPath,
      [new URL("../../web/scripts/seerr-requests-browser-smoke.mjs", import.meta.url).pathname],
      {
        cwd: new URL("../../../", import.meta.url).pathname,
        encoding: "utf8",
        timeout: 150_000,
        env: {
          ...process.env,
          STREAMSPACE_SEERR_BROWSER_API_URL: apiUrl.origin,
          STREAMSPACE_SEERR_BROWSER_TLS_KEY: tlsKeyPath,
          STREAMSPACE_SEERR_BROWSER_TLS_CERT: tlsCertPath,
          STREAMSPACE_SEERR_BROWSER_PROFILE_MAPPED: profileIds.second,
          STREAMSPACE_SEERR_BROWSER_PROFILE_UNLINKED: profileIds.unlinked,
          STREAMSPACE_SEERR_BROWSER_PROFILE_EXPIRED: profileIds.expired,
          STREAMSPACE_SEERR_BROWSER_EMAIL: authEmail,
          STREAMSPACE_SEERR_BROWSER_PASSWORD: authPassword,
        },
      },
    )
    if (browserSmoke.status !== 0) {
      const browserOutput = [browserSmoke.stdout, browserSmoke.stderr].filter(Boolean).join("\n")
      const browserFailure = browserOutput.match(/Seerr browser smoke failed during ([^\r\n]+)/)?.[1]
      stage = browserFailure ? `real Chromium Add to Library UI: ${browserFailure}` : "real Chromium Add to Library UI check failed"
      throw new Error("Real Chromium Add to Library UI smoke failed")
    }
    console.log(browserSmoke.stdout?.trim() ?? "")
  }

  stage = "safe simulated outage response"
  const outageClient = new SeerrSessionReadClient("http://127.0.0.1:1", resolver)
  const outageApp = Fastify()
  await outageApp.register(sensible)
  registerSeerrSessionRoutes(outageApp, { auth, db: database.db, seerrSessionRead: outageClient } as RouteContext)
  apps.push(outageApp)
  const outage = await outageApp.inject({
    method: "GET",
    url: `/v1/profiles/${profileIds.second}/seerr/requests`,
    headers: { cookie: streamspaceCookie },
  })
  if (
    outage.statusCode !== 502 ||
    outage.json().message !== "Seerr request status is unavailable" ||
    input.grants.some((grant) => outage.body.includes(grant.sessionCookie) || outage.body.includes(grant.userId))
  ) {
    throw new Error("Upstream Seerr outage was not reduced to the safe generic Streamspace response")
  }

  stage = "safe actual Seerr outage response and restart"
  stage = "stop disposable Seerr"
  docker("stop")
  try {
    stage = "actual Seerr outage route request"
    const actualOutage = await browserRequest(profileIds.second)
    stage = `actual Seerr outage route returned HTTP ${actualOutage.statusCode}`
    if (
      actualOutage.statusCode !== 502 ||
      actualOutage.json().message !== "Seerr request status is unavailable" ||
      input.grants.some((grant) => actualOutage.body.includes(grant.sessionCookie) || actualOutage.body.includes(grant.userId))
    ) {
      throw new Error("Actual disposable Seerr outage did not produce a safe Streamspace response")
    }
  } finally {
    stage = "restart disposable Seerr"
    docker("start")
  }
  stage = "wait for Seerr recovery"
  await waitForSeerr()
  stage = "completed"

  console.log("PASS real Better Auth and Seerr route: disposable browser login used a real Better Auth cookie; two synthetic profiles used distinct real disposable non-admin Seerr sessions across database/store recreation; encrypted rows, mapped readiness and own-list reads passed; profile unlink, mismatch, expiry and ownership denial passed; no content-request write was called.")
} catch {
  console.error(`Disposable Seerr session-route smoke failed at stage: ${stage}`)
  throw new Error(`Disposable Seerr session-route smoke failed at stage: ${stage}`)
} finally {
  await Promise.all(apps.map((app) => app.close().catch(() => undefined)))
  await database?.pool.end().catch(() => undefined)
  await postgres?.stop().catch(() => undefined)
  if (tlsDirectory) rmSync(tlsDirectory, { recursive: true, force: true })
}
