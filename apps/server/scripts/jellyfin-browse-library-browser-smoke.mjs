import { spawn, spawnSync } from "node:child_process"
import net from "node:net"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const origin = process.env.STREAMSPACE_BROWSE_AUTH_ORIGIN
const email = process.env.STREAMSPACE_BROWSE_AUTH_EMAIL
const password = process.env.STREAMSPACE_BROWSE_AUTH_PASSWORD
const mappedProfileId = process.env.STREAMSPACE_BROWSE_MAPPED_PROFILE_ID
const unlinkedProfileId = process.env.STREAMSPACE_BROWSE_UNLINKED_PROFILE_ID
const foreignProfileId = process.env.STREAMSPACE_BROWSE_FOREIGN_PROFILE_ID
if (![origin, email, password, mappedProfileId, unlinkedProfileId, foreignProfileId].every(Boolean)) {
  throw new Error("Authenticated Jellyfin browse smoke inputs are incomplete.")
}
const pagePath = "/dev/jellyfin-browse-library-smoke.html"
const browserProfile = mkdtempSync(join(tmpdir(), "streamspace-jellyfin-browse-"))

function findBrowser() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN
  for (const candidate of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    const result = spawnSync("which", [candidate], { encoding: "utf8" })
    if (result.status === 0) return result.stdout.trim()
  }
  throw new Error("Chromium is required for the authenticated Jellyfin browse smoke.")
}

async function reservePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Could not reserve a Chromium debugging port.")
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  return address.port
}

async function waitForDevTools(port, child) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("Chromium exited before DevTools became ready.")
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error("Chromium DevTools did not become ready.")
}

class DevToolsPage {
  nextId = 0
  pending = new Map()
  requestPaths = []
  requestPathsById = new Map()
  scriptResponses = []
  scriptFailures = []
  constructor(socket) {
    this.socket = socket
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data)
      if (message.method === "Network.requestWillBeSent") {
        try {
          const path = new URL(message.params.request.url).pathname
          this.requestPaths.push(path)
          this.requestPathsById.set(message.params.requestId, path)
        } catch {}
      }
      if (message.method === "Network.responseReceived" && message.params.type === "Script") {
        try {
          this.scriptResponses.push({
            path: new URL(message.params.response.url).pathname,
            status: message.params.response.status,
            mime: message.params.response.mimeType,
          })
        } catch {}
      }
      if (message.method === "Network.loadingFailed" && message.params.type === "Script") {
        this.scriptFailures.push({
          path: this.requestPathsById.get(message.params.requestId) ?? "script",
          reason: message.params.errorText,
        })
      }
      if (message.id === undefined) return
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (message.error) pending.reject(new Error(message.error.message))
      else pending.resolve(message.result)
    })
  }
  async send(method, params = {}) {
    const id = ++this.nextId
    const result = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }))
    this.socket.send(JSON.stringify({ id, method, params }))
    return result
  }
  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    })
    if (result.exceptionDetails) throw new Error("Browser smoke script failed in the page.")
    return result.result?.value
  }
  async waitFor(expression, label, timeout = 20_000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const ready = await this.evaluate(expression)
      if (ready) return ready
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    throw new Error(`Timed out waiting for ${label}.`)
  }
}

const chrome = spawn(findBrowser(), [
  "--headless=new",
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--ignore-certificate-errors",
  "--no-proxy-server",
  "--remote-allow-origins=*",
  `--remote-debugging-port=${await reservePort()}`,
  `--user-data-dir=${browserProfile}`,
  "about:blank",
], { detached: process.platform !== "win32", stdio: "ignore" })
let page
try {
  const devToolsPort = Number(chrome.spawnargs.find((arg) => arg.startsWith("--remote-debugging-port="))?.split("=")[1])
  if (!Number.isInteger(devToolsPort)) throw new Error("Chromium debugging port was not set.")
  await waitForDevTools(devToolsPort, chrome)
  const tabResponse = await fetch(
    `http://127.0.0.1:${devToolsPort}/json/new?${encodeURIComponent(`${origin}${pagePath}`)}`,
    { method: "PUT" },
  )
  if (!tabResponse.ok) throw new Error("Chromium could not open the private HTTPS Library fixture page.")
  const target = await tabResponse.json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await once(socket, "open")
  page = new DevToolsPage(socket)
  await page.send("Page.enable")
  await page.send("Network.enable")
  await page.send("Runtime.enable")
  const navigation = await page.send("Page.navigate", { url: `${origin}${pagePath}` })
  if (navigation.errorText) throw new Error("Chromium could not navigate to the private HTTPS Library fixture.")
  await page.waitFor(`location.origin === ${JSON.stringify(new URL(origin).origin)} && document.readyState === "complete"`, "the built Library fixture page")

  const signIn = await page.evaluate(`(async () => {
    const response = await fetch("/api/auth/sign-in/email", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: ${JSON.stringify(email)}, password: ${JSON.stringify(password)} })
    })
    return { status: response.status, cookieVisible: document.cookie.includes("session_token=") }
  })()`)
  if (signIn.status !== 200 || signIn.cookieVisible) throw new Error(`Better Auth sign-in failed (HTTP ${signIn.status}, script-readable cookie ${signIn.cookieVisible}).`)

  const mount = (profileId) => page.evaluate(`(() => {
    if (typeof window.showJellyfinBrowseProfile !== "function") return false
    window.showJellyfinBrowseProfile(${JSON.stringify(profileId)})
    return true
  })()`)
  if (!await mount(mappedProfileId)) {
    const fixtureScripts = await page.evaluate(`({
      paths: [...document.querySelectorAll("script")].map((script) => new URL(script.src, location.href).pathname),
      hook: typeof window.showJellyfinBrowseProfile
    })`)
    throw new Error(
      `The production-built React Library fixture did not expose its test-only mount hook (scripts ${fixtureScripts.paths.join(",") || "none"}; hook ${fixtureScripts.hook}; loaded ${JSON.stringify(page.scriptResponses)}; failures ${JSON.stringify(page.scriptFailures)}).`,
    )
  }
  await page.waitFor(`document.body.innerText.includes("Profile A Fixture") && document.body.innerText.includes("Browse only")`, "the mapped Jellyfin title in the React Library")
  const mappedApi = await page.evaluate(`(async () => {
    const response = await fetch("/v1/profiles/${mappedProfileId}/jellyfin/library", { credentials: "include" })
    return { status: response.status, body: await response.text() }
  })()`)
  if (
    mappedApi.status !== 200 ||
    !mappedApi.body.includes("Profile A Fixture") ||
    mappedApi.body.includes("http://") ||
    mappedApi.body.includes("https://") ||
    /"(?:accessToken|apiKey|authorization|playbackUrl|streamUrl)"\s*:/i.test(mappedApi.body)
  ) {
    throw new Error("Mapped Library API did not return safe title metadata without URL or credential fields.")
  }
  const mappedApiHasExternalUrl = mappedApi.body.includes("http://") || mappedApi.body.includes("https://")
  const mappedUi = await page.evaluate(`({
    text: document.body.innerText,
    hasVideo: Boolean(document.querySelector("video")),
    hasPlay: [...document.querySelectorAll("button")].some((button) => /play/i.test(button.innerText)),
    hasExternalUrl: ${mappedApiHasExternalUrl},
    hasStreamRequest: performance.getEntriesByType("resource").some((entry) => {
      const path = new URL(entry.name).pathname.toLowerCase()
      return path.includes("/videos/") || path.includes("/stream")
    })
  })`)
  if (mappedUi.hasVideo || mappedUi.hasPlay || mappedUi.hasExternalUrl || mappedUi.hasStreamRequest) {
    throw new Error("Browse-only Library rendered a playback control, media URL, video element, or media request.")
  }

  if (!await mount(unlinkedProfileId)) throw new Error("Could not switch the Library fixture to the unlinked profile.")
  await page.waitFor(`document.body.innerText.includes("not linked to a Jellyfin user")`, "the unlinked-profile Library state")
  if (await page.evaluate(`document.body.innerText.includes("Profile A Fixture")`)) throw new Error("Mapped title remained visible after switching to an unlinked profile.")

  const foreignStatus = await page.evaluate(`(async () => {
    const response = await fetch("/v1/profiles/${foreignProfileId}/jellyfin/library", { credentials: "include" })
    const body = await response.text()
    return { status: response.status, leaksTitle: body.includes("Profile A Fixture") }
  })()`)
  if (foreignStatus.status !== 403 || foreignStatus.leaksTitle) throw new Error(`Foreign profile access was not denied safely (HTTP ${foreignStatus.status}).`)

  const signOut = await page.evaluate(`(async () => (await fetch("/api/auth/sign-out", {
    method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}"
  })).status)()`)
  if (signOut !== 200) throw new Error(`Better Auth sign-out failed (HTTP ${signOut}).`)
  const loggedOutStatus = await page.evaluate(`(async () => (await fetch("/v1/profiles/${mappedProfileId}/jellyfin/library", { credentials: "include" })).status)()`)
  if (loggedOutStatus !== 401) throw new Error(`Logged-out Library API request was not denied (HTTP ${loggedOutStatus}).`)
  if (page.requestPaths.some((path) => /private\/jellyfin|\/stream|\/PlaybackInfo/i.test(path))) {
    throw new Error("Browse-only UI requested a media or playback endpoint.")
  }
  console.log("PASS Chromium cookie jar: real Better Auth login, mapped React Library title, unlinked-profile state, foreign-profile denial, no playback control/media URL, and logged-out denial.")
} finally {
  try { await page?.socket.close() } catch {}
  if (chrome.pid) {
    try {
      if (process.platform !== "win32") process.kill(-chrome.pid, "SIGTERM")
      else chrome.kill("SIGTERM")
    } catch {}
  }
  await Promise.race([once(chrome, "exit").catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 5_000))])
  rmSync(browserProfile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}
