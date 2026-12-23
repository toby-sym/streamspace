import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { eq } from "drizzle-orm"
import Fastify from "fastify"
import sensible from "@fastify/sensible"
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import type { Auth } from "../src/auth.js"
import { createDatabase } from "../src/db/index.js"
import { householdMembers, households, profiles, seerrProfileSessions, users } from "../src/db/schema.js"
import type { RouteContext } from "../src/route-modules/context.js"
import { registerSeerrSessionRoutes } from "../src/route-modules/seerr-session-routes.js"
import { registerSeerrRoutes } from "../src/route-modules/seerr-routes.js"
import { registerSeerrRequestRoutes } from "../src/route-modules/seerr-request-routes.js"
import { SeerrSessionRequestBoundary } from "../src/seerr/request-boundary.js"
import { SeerrSessionReadClient } from "../src/seerr/session-client.js"
import { SeerrProfileSessionStore } from "../src/seerr/session-store.js"
import { SeerrSessionLinkClient } from "../src/seerr/session-link-client.js"
import { runPrivateRootAppSmoke } from "./jellyfin-private-root-app-smoke.js"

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
  /** Test-only fixed synthetic movie ID, passed only by the disposable smoke. */
  requestFixtureMediaId?: number
  /** Separate browser-flow movie to avoid reusing the route-level request fixture. */
  browserRequestFixtureMediaId?: number
  /** Disposable user credentials, accepted only in the fixed local-metadata smoke mode. */
  linkCredentials?: Array<{ profileId: string; email: string; password: string }>
  /** Two new mapped Seerr users reserved for the real built-app browser smoke. */
  browserCredentials?: Array<{ email: string; password: string }>
  /** Stable synthetic profile IDs reused by the following imported-media UI pass. */
  browserProfileIds?: [string, string]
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
    input.grants.length !== 4 ||
    (input.requestFixtureMediaId !== undefined && input.requestFixtureMediaId !== 731577) ||
    (input.browserRequestFixtureMediaId !== undefined && (
      input.browserRequestFixtureMediaId !== 731578 || input.requestFixtureMediaId !== 731577 || !input.browserCredentials
    )) ||
    (input.browserProfileIds !== undefined && (
      !Array.isArray(input.browserProfileIds) || input.browserProfileIds.length !== 2 ||
      input.browserProfileIds.some((value) => typeof value !== "string" || !/^[0-9a-f-]{36}$/i.test(value))
    )) ||
    (input.linkCredentials !== undefined && (
      input.requestFixtureMediaId !== 731577 ||
      !Array.isArray(input.linkCredentials) ||
      input.linkCredentials.length !== 3 ||
      input.linkCredentials.some((value) => typeof value.profileId !== "string" || typeof value.email !== "string" || typeof value.password !== "string")
    ))
    || (input.browserCredentials !== undefined && (
      input.requestFixtureMediaId !== 731577 ||
      !Array.isArray(input.browserCredentials) ||
      input.browserCredentials.length !== 2 ||
      input.browserCredentials.some((value) => typeof value.email !== "string" || typeof value.password !== "string")
    ))
  ) {
    throw new Error("Invalid disposable route-smoke input")
  }
  return input
}

const input = await readInput()
let postgres: StartedPostgreSqlContainer | undefined
let database: ReturnType<typeof createDatabase> | undefined
const apps: Array<Awaited<ReturnType<typeof Fastify>>> = []
const routeFetches: Array<{ path: string; method: string; cookie: string | null; status: number | null }> = []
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

  const ownerId = "seerr-route-smoke-owner"
  const otherOwnerId = "seerr-route-smoke-other-owner"
  const householdId = randomUUID()
  const otherHouseholdId = randomUUID()
  const profileIds = {
    first: input.grants[0]!.profileId,
    second: input.grants[1]!.profileId,
    mismatch: input.grants[2]!.profileId,
    expired: input.grants[3]!.profileId,
    unlinked: randomUUID(),
    noPermission: input.linkCredentials?.[2]?.profileId ?? randomUUID(),
    browserFirst: input.browserProfileIds?.[0] ?? randomUUID(),
    browserSecond: input.browserProfileIds?.[1] ?? randomUUID(),
    outside: randomUUID(),
  }
  await database.db.insert(users).values([
    { id: ownerId, name: "Disposable Route Owner", email: "seerr-route-owner@example.test", role: "owner" },
    { id: otherOwnerId, name: "Other Route Owner", email: "seerr-route-other@example.test", role: "member" },
  ])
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
    { id: profileIds.noPermission, householdId, name: "No-permission disposable profile" },
    { id: profileIds.browserFirst, householdId, name: "Fixture Profile" },
    { id: profileIds.browserSecond, householdId, name: "Fixture Profile Two" },
    { id: profileIds.outside, householdId: otherHouseholdId, name: "Outside household profile" },
  ])

  stage = "real Seerr session route setup"
  const auth = {
    api: {
      getSession: async ({ headers }: { headers: Headers }) => {
        if (headers.get("authorization") !== "Bearer disposable-streamspace-login") return null
        return {
          user: { id: ownerId, email: "seerr-route-owner@example.test" },
          session: { id: "disposable-streamspace-session", createdAt: new Date() },
        }
      },
    },
  } as unknown as Auth

  const encryptionKey = Buffer.alloc(32, 17)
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
  const allowSyntheticRequest = input.requestFixtureMediaId === 731577
  const allowBrowserSyntheticRequest = input.browserRequestFixtureMediaId === 731578 && Boolean(input.browserCredentials)
  const upstreamFetch: typeof fetch = async (request, init) => {
    const url = new URL(String(request))
    const cookie = new Headers(init?.headers).get("cookie")
    const method = init?.method ?? "GET"
    const requestBody = typeof init?.body === "string" ? JSON.parse(init.body) as unknown : undefined
    const allowedLoginCredentials = [
      ...(input.linkCredentials ?? []),
      ...(input.browserCredentials ?? []),
    ]
    const localLogin = method === "POST" && url.pathname === "/api/v1/auth/local" &&
      allowedLoginCredentials.some((credential) =>
        requestBody && typeof requestBody === "object" &&
        (requestBody as { email?: unknown }).email === credential.email &&
        (requestBody as { password?: unknown }).password === credential.password,
      ) === true
    if (
      url.origin !== input.baseUrl ||
      (method !== "GET" && !localLogin &&
      !(method === "POST" && url.pathname === "/api/v1/request" && (
        (allowSyntheticRequest && JSON.stringify(requestBody) === JSON.stringify({ mediaType: "movie", mediaId: 731577 })) ||
        (allowBrowserSyntheticRequest && JSON.stringify(requestBody) === JSON.stringify({ mediaType: "movie", mediaId: 731578 }))
      )))
    ) {
      throw new Error("Disposable route smoke permits only fixed Seerr session and synthetic request paths")
    }
    try {
      const raw = execFileSync(
        "docker",
        [
          "exec",
          "-i",
          input.probeContainer,
          "node",
          "-e",
          "let text='';for await(const part of process.stdin)text+=part;const input=JSON.parse(text);fetch(new URL(input.path,'http://seerr:5055'),{method:input.method,headers:{accept:'application/json',...(input.cookie?{cookie:input.cookie}:{}),...(input.body?{'content-type':'application/json'}:{})},...(input.body?{body:JSON.stringify(input.body)}:{}),redirect:'error',signal:AbortSignal.timeout(8000)}).then(async response=>{const body=await response.text();if(body.length>1048576)throw new Error('response too large');const setCookies=typeof response.headers.getSetCookie==='function'?response.headers.getSetCookie():[response.headers.get('set-cookie')||''];process.stdout.write(JSON.stringify({status:response.status,body,setCookies}))}).catch(()=>{process.stdout.write(JSON.stringify({transportError:true}));process.exitCode=2})",
        ],
        {
          input: JSON.stringify({ path: url.pathname + url.search, method, body: requestBody, cookie }),
          encoding: "utf8",
          timeout: 12_000,
          stdio: ["pipe", "pipe", "ignore"],
        },
      )
      const result = JSON.parse(raw) as { status?: number; body?: string; setCookies?: string[]; transportError?: boolean }
      if (result.transportError || typeof result.status !== "number" || typeof result.body !== "string") {
        throw new Error("Disposable Seerr network probe failed")
      }
      routeFetches.push({ path: url.pathname, method, cookie, status: result.status })
      const headers = new Headers({ "content-type": "application/json" })
      for (const setCookie of result.setCookies ?? []) headers.append("set-cookie", setCookie)
      return new Response(result.body, { status: result.status, headers })
    } catch {
      routeFetches.push({ path: url.pathname, method, cookie, status: null })
      throw new Error("Disposable Seerr upstream request failed")
    }
  }
  const client = new SeerrSessionReadClient(input.baseUrl, resolver, upstreamFetch)
  const app = Fastify()
  await app.register(sensible)
  const inboundRequests: Array<{ url: string; hasCookie: boolean }> = []
  const linkTrace: string[] = []
  const observedLinkFetch: typeof fetch = async (request, init) => {
    const url = new URL(request instanceof Request ? request.url : String(request))
    const path = url.pathname === "/api/v1/auth/local"
      ? "auth-local"
      : url.pathname === "/api/v1/auth/me"
        ? "auth-me"
        : "other"
    try {
      const response = await upstreamFetch(request, init)
      if (path === "auth-local") {
        const cookieHeaders = typeof response.headers.getSetCookie === "function"
          ? response.headers.getSetCookie()
          : [response.headers.get("set-cookie") ?? ""]
        linkTrace.push(`auth-local:${response.status}:session-cookie=${cookieHeaders.some((value) => /(?:^|[,;]\s*)connect\.sid=/i.test(value)) ? "yes" : "no"}`)
      } else if (path === "auth-me") {
        const body = await response.clone().json().catch(() => null) as Record<string, unknown> | null
        const validId = typeof body?.id === "string" || (typeof body?.id === "number" && Number.isSafeInteger(body.id))
        const validPermissions = typeof body?.permissions === "number" && Number.isSafeInteger(body.permissions)
        linkTrace.push(`auth-me:${response.status}:identity=${validId ? "valid" : "invalid"}:permissions=${validPermissions ? "number" : "missing"}:admin=${validPermissions && ((body!.permissions as number) & 2) !== 0 ? "yes" : "no"}`)
      } else {
        linkTrace.push(`unexpected-path:${response.status}`)
      }
      return response
    } catch (error) {
      const name = error instanceof Error && ["TypeError", "Error"].includes(error.name) ? error.name : "unknown"
      const cause = error instanceof Error && error.cause && typeof error.cause === "object"
        ? (error.cause as { code?: unknown }).code
        : undefined
      const code = typeof cause === "string" && /^[A-Z0-9_]{2,32}$/.test(cause) ? cause : "none"
      linkTrace.push(`${path}:transport-error:${name}:${code}`)
      throw new Error("Disposable Seerr link fetch failed")
    }
  }
  const sessionLink = input.linkCredentials
    ? new SeerrSessionLinkClient(input.baseUrl, store, observedLinkFetch)
    : undefined
  app.addHook("onRequest", async (request) => {
    inboundRequests.push({ url: request.url, hasCookie: Boolean(request.headers.cookie) })
  })
  registerSeerrSessionRoutes(app, {
    auth,
    db: database.db,
    seerrSessionRead: client,
    ...(sessionLink ? { seerrSessionLink: sessionLink } : {}),
  } as RouteContext)
  if (allowSyntheticRequest) registerSeerrRoutes(app, {
    auth,
    db: database.db,
    seerrSessionRead: client,
    seerrRequest: new SeerrSessionRequestBoundary(input.baseUrl, resolver, true, upstreamFetch),
  } as RouteContext)
  if (allowSyntheticRequest) registerSeerrRequestRoutes(app, {
    auth,
    db: database.db,
    seerrRequest: new SeerrSessionRequestBoundary(input.baseUrl, resolver, true, upstreamFetch),
  } as RouteContext)
  apps.push(app)

  const browserRequest = async (profileId: string) => app.inject({
    method: "GET",
    url: `/v1/profiles/${profileId}/seerr/requests`,
    headers: { authorization: "Bearer disposable-streamspace-login" },
  })
  const browserReadiness = async (profileId: string) => app.inject({
    method: "GET",
    url: `/v1/profiles/${profileId}/seerr/connection`,
    headers: { authorization: "Bearer disposable-streamspace-login" },
  })
  if (input.linkCredentials) {
    stage = "profile A and B link through normal Streamspace profile routes"
    for (const credentials of input.linkCredentials) {
      const linked = await app.inject({
        method: "POST",
        url: `/v1/profiles/${credentials.profileId}/seerr/connection`,
        headers: { authorization: "Bearer disposable-streamspace-login" },
        payload: { email: credentials.email, password: credentials.password },
      })
      if (linked.statusCode !== 200 || linked.json().state !== "linked") {
        const state = linked.json<{ state?: unknown }>().state
        const safeState = typeof state === "string" && /^[a-z-]{1,48}$/.test(state) ? state : "unknown"
        stage = `profile link response status=${linked.statusCode} state=${safeState} trace=${linkTrace.join(",") || "no-upstream-call"}`
        throw new Error(`Owned Streamspace profile link returned status=${linked.statusCode} state=${safeState}`)
      }
      if (linked.body.includes(credentials.password) || linked.body.includes(credentials.email)) {
        throw new Error("Seerr link response exposed submitted credentials")
      }
    }
  }
  const firstActiveGrant = await resolver(profileIds.first)
  const secondActiveGrant = await resolver(profileIds.second)
  if (!firstActiveGrant || !secondActiveGrant) {
    throw new Error("Profile-linked Seerr session was not persisted")
  }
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
  if (input.linkCredentials) {
    stage = "linked profile without request permission remains preview-only"
    const noPermission = await browserReadiness(profileIds.noPermission)
    if (noPermission.statusCode !== 200 || noPermission.json().state !== "no-request-permission") {
      throw new Error("A real linked Seerr profile without request permission was not denied")
    }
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

  if (allowSyntheticRequest) {
    stage = "linked profile search through the authenticated Streamspace endpoint"
    const searchTraceStart = routeFetches.length
    const search = await app.inject({
      method: "GET",
      url: `/v1/profiles/${profileIds.first}/seerr/search?q=Streamspace%20Disposable%20Fixture`,
      headers: { authorization: "Bearer disposable-streamspace-login" },
    })
    const searchBody = search.json() as { state?: string; submissionMode?: string; items?: Array<{ id: number; title: string }> }
    stage = `profile search HTTP ${search.statusCode} state=${searchBody.state ?? "missing"} mode=${searchBody.submissionMode ?? "missing"} items=${searchBody.items?.length ?? 0} upstream=${routeFetches.slice(searchTraceStart).map(({ path, status }) => `${path.split("/api/v1/").pop() ?? "unknown"}:${status ?? "unreachable"}`).join(",") || "none"}`
    if (
      search.statusCode !== 200 ||
      searchBody.state !== "ready" ||
      searchBody.submissionMode !== "live" ||
      !searchBody.items?.some((item) => item.id === 731577 && item.title === "Streamspace Disposable Fixture")
    ) {
      throw new Error("Linked profile did not receive the fixed local-metadata search through Streamspace")
    }

    stage = "profile A synthetic Seerr request submission"
    const submit = await app.inject({
      method: "POST",
      url: `/v1/profiles/${profileIds.first}/seerr/requests`,
      headers: { authorization: "Bearer disposable-streamspace-login" },
      payload: { mediaId: input.requestFixtureMediaId, mediaType: "movie" },
    })
    if (submit.statusCode !== 200 || submit.json().state !== "submitted") {
      throw new Error("Mapped profile did not submit the fixed synthetic Seerr request")
    }
    for (const grant of input.grants) {
      if (submit.body.includes(grant.sessionCookie) || submit.body.includes(grant.userId)) {
        throw new Error("Seerr session material appeared in the synthetic request response")
      }
    }

    stage = "profile A request status after submission"
    const submittedStatus = await browserRequest(profileIds.first)
    const submittedStatusBody = submittedStatus.json() as {
      state?: string
      requests?: Array<{ title?: string; requestStatus?: string; availability?: string }>
    }
    if (
      submittedStatus.statusCode !== 200 ||
      submittedStatusBody.state !== "ready-for-read" ||
      !submittedStatusBody.requests?.some((request) =>
        request.title === "Streamspace Disposable Fixture" && request.requestStatus === "pending-approval")
    ) {
      const first = submittedStatusBody.requests?.[0]
      stage = `profile A status state=${submittedStatusBody.state ?? "missing"} count=${submittedStatusBody.requests?.length ?? -1} first=${first?.title ?? "none"}/${first?.requestStatus ?? "none"}/${first?.availability ?? "none"}`
      throw new Error("Seerr profile status did not match the pending synthetic request")
    }

    stage = "profile B request isolation after profile A submission"
    const otherProfileStatus = await browserRequest(profileIds.second)
    if (
      otherProfileStatus.statusCode !== 200 ||
      otherProfileStatus.json().state !== "ready-for-read" ||
      otherProfileStatus.json().requests.length !== 0
    ) {
      throw new Error("A second Seerr profile saw a request made by the first profile")
    }

    stage = "Seerr duplicate request handling without retry"
    const duplicate = await app.inject({
      method: "POST",
      url: `/v1/profiles/${profileIds.first}/seerr/requests`,
      headers: { authorization: "Bearer disposable-streamspace-login" },
      payload: { mediaId: input.requestFixtureMediaId, mediaType: "movie" },
    })
    if (duplicate.statusCode !== 200 || duplicate.json().state !== "duplicate") {
      throw new Error("Seerr duplicate was not safely surfaced to Streamspace")
    }
    const writeAttempts = routeFetches.filter(({ path, method, status }) => path === "/api/v1/request" && method === "POST" && status !== null)
    if (writeAttempts.length !== 2 || writeAttempts.some(({ cookie }) => !cookie)) {
      throw new Error("Synthetic request path retried or lost the mapped user session")
    }
    console.log("PASS: real pinned Seerr accepted one local-metadata synthetic request for the mapped profile, showed only that profile's pending status, kept the other profile empty, and returned duplicate on the single explicit repeat.")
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
    headers: { authorization: "Bearer disposable-streamspace-login" },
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

  stage = "browser request privacy audit"
  if (inboundRequests.some((request) => request.hasCookie || request.url.includes("userId="))) {
    throw new Error("A browser-side Streamspace API request contained a Seerr cookie or upstream user mapping")
  }
  stage = "upstream request path privacy audit"
  if (routeFetches.some(({ path }) => /user\/\d+\/requests/.test(path))) {
    throw new Error("A profile route put the mapped Seerr identity in an upstream request path")
  }
  if (input.browserCredentials) {
    stage = "actual built web app and Better Auth browser Seerr journey"
    await runPrivateRootAppSmoke({
      db: database.db,
      databaseUrl: postgres.getConnectionUri(),
      profileOneId: profileIds.browserFirst,
      profileTwoId: profileIds.browserSecond,
      ownerId,
      email: "seerr-route-owner@example.test",
      onStage: (rootStage) => { stage = rootStage },
      seerr: {
        url: input.baseUrl,
        profileOne: input.browserCredentials[0]!,
        profileTwo: input.browserCredentials[1]!,
        browserFixtureMediaId: input.browserRequestFixtureMediaId,
      },
      seerrFetch: upstreamFetch,
    })
  }
  stage = "verified route session call counts"
  const firstCookieUsed = routeFetches.filter((call) => call.cookie === firstActiveGrant.sessionCookie).map((call) => call.path)
  const secondCookieUsed = routeFetches.filter((call) => call.cookie === secondActiveGrant.sessionCookie).map((call) => call.path)
  const safeCallKinds = (cookie: string) => routeFetches
    .filter((call) => call.cookie === cookie)
    .map(({ path, method, status }) => {
      const endpoint = path.endsWith("/auth/me")
        ? "identity"
        : path.endsWith("/request")
          ? "requests"
          : path.endsWith("/search")
            ? "search"
            : path.endsWith("/movie/731577")
              ? "synthetic-movie"
              : "other"
      return `${method}:${endpoint}:${status ?? "offline"}`
    })
    .join(",")
  stage = `verified route session call counts first=${firstCookieUsed.length} [${safeCallKinds(firstActiveGrant.sessionCookie)}] second=${secondCookieUsed.length} [${safeCallKinds(secondActiveGrant.sessionCookie)}]`
  if (
    firstCookieUsed.length !== (allowSyntheticRequest ? 14 : 3) ||
    secondCookieUsed.length !== (allowSyntheticRequest ? 9 : 7) ||
    firstCookieUsed.some((path) => !path.endsWith("/auth/me") && !path.endsWith("/request") && path !== "/api/v1/search" && !path.endsWith("/movie/731577")) ||
    secondCookieUsed.some((path) => !path.endsWith("/auth/me") && !path.endsWith("/request"))
  ) {
    throw new Error("Each mapped profile did not use its own Seerr session for the verified user and list endpoints")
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
    headers: { authorization: "Bearer disposable-streamspace-login" },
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

  console.log(
    allowSyntheticRequest
      ? "PASS actual Streamspace HTTP routes with persisted profile sessions: mapped Seerr request/status plus read isolation, encrypted grants, unlink, and unmapped/mismatched/expired/non-owned denial checks passed."
      : "PASS actual Streamspace HTTP route with persisted profile sessions: encrypted grants, mapped readiness and own-list reads, unlink isolation, and unmapped/mismatched/expired/non-owned denial checks passed; no request write endpoint was called.",
  )
} catch {
  console.error(`Disposable Seerr session-route smoke failed at stage: ${stage}`)
  throw new Error(`Disposable Seerr session-route smoke failed at stage: ${stage}`)
} finally {
  await Promise.all(apps.map((app) => app.close().catch(() => undefined)))
  await database?.pool.end().catch(() => undefined)
  await postgres?.stop().catch(() => undefined)
}
