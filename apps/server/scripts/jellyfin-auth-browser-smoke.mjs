import { spawn, spawnSync } from "node:child_process"
import net from "node:net"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const origin = process.env.STREAMSPACE_AUTH_BROWSER_ORIGIN
const email = process.env.STREAMSPACE_AUTH_BROWSER_EMAIL
const password = process.env.STREAMSPACE_AUTH_BROWSER_PASSWORD
const profileId = process.env.STREAMSPACE_AUTH_BROWSER_PROFILE_ID
const itemId = process.env.STREAMSPACE_AUTH_BROWSER_ITEM_ID
const useLibraryUi = process.env.STREAMSPACE_AUTH_BROWSER_USE_LIBRARY_UI === "1"
const secondProfileId = process.env.STREAMSPACE_AUTH_BROWSER_SECOND_PROFILE_ID
if (![origin, email, password, profileId, itemId].every(Boolean)) {
  throw new Error("Authenticated browser smoke inputs are incomplete.")
}
if (useLibraryUi && !secondProfileId) throw new Error("The private Library resume smoke needs a second disposable profile.")
const mediaPath = `/private/jellyfin/${encodeURIComponent(profileId)}/${encodeURIComponent(itemId)}`
const startPath = useLibraryUi
  ? `/dev/private-jellyfin-library-smoke.html?profileId=${encodeURIComponent(profileId)}`
  : "/test-only/browser-session"
const browserProfile = mkdtempSync(join(tmpdir(), "streamspace-auth-browser-"))

function findBrowser() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN
  for (const candidate of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    const result = spawnSync("which", [candidate], { encoding: "utf8" })
    if (result.status === 0) return result.stdout.trim()
  }
  throw new Error("Chromium is required for the authenticated browser smoke.")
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
  mediaResponses = []
  networkFailures = []
  loadEventCount = 0
  constructor(socket) {
    this.socket = socket
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data)
      if (message.method === "Page.loadEventFired") this.loadEventCount += 1
      if (message.method === "Network.responseReceived" && message.params.response.url.includes("/private/jellyfin/")) {
        this.mediaResponses.push(message.params.response.status)
      }
      if (message.method === "Network.loadingFailed") this.networkFailures.push(message.params.errorText ?? "unknown network error")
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
  async waitForLoadAfter(previousCount, label, timeout = 10_000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (this.loadEventCount > previousCount) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`Timed out waiting for browser navigation to finish (${label}).`)
  }
}

const chrome = spawn(findBrowser(), [
  "--headless=new",
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--autoplay-policy=no-user-gesture-required",
  "--ignore-certificate-errors",
  "--no-proxy-server",
  "--remote-allow-origins=*",
  `--remote-debugging-port=${await reservePort()}`,
  `--user-data-dir=${browserProfile}`,
  "about:blank",
], { detached: process.platform !== "win32", stdio: "ignore" })
let page
let devToolsPort
try {
  // The browser is launched with a fixed debug port through the environment-independent
  // reservation above. Discover the one listener from Chromium's command line below.
  const args = chrome.spawnargs
  devToolsPort = Number(args.find((arg) => arg.startsWith("--remote-debugging-port="))?.split("=")[1])
  if (!Number.isInteger(devToolsPort)) throw new Error("Chromium debugging port was not set.")
  await waitForDevTools(devToolsPort, chrome)
  const tabResponse = await fetch(
    `http://127.0.0.1:${devToolsPort}/json/new?${encodeURIComponent(`${origin}${startPath}`)}`,
    { method: "PUT" },
  )
  if (!tabResponse.ok) throw new Error("Chromium could not open the private HTTPS fixture page.")
  const target = await tabResponse.json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await once(socket, "open")
  page = new DevToolsPage(socket)
  await page.send("Page.enable")
  await page.send("Network.enable")
  await page.send("Runtime.enable")
  const navigation = await page.send("Page.navigate", { url: `${origin}${startPath}` })
  if (navigation.errorText) throw new Error(`Chromium could not navigate to the private HTTPS fixture page (${navigation.errorText}).`)
  await page.waitFor(`location.origin === ${JSON.stringify(new URL(origin).origin)} && document.readyState === 'complete'`, "the private HTTPS fixture page")
  const pageIdentity = await page.evaluate("({ origin: location.origin, path: location.pathname, title: document.title, body: document.body.innerText.slice(0, 100) })")
  if (pageIdentity.origin !== origin) {
    throw new Error(`Chromium did not load the expected private HTTPS origin (origin ${pageIdentity.origin}; path ${pageIdentity.path}; title ${pageIdentity.title}; page ${pageIdentity.body.replace(/\\s+/g, " ").slice(0, 80)}).`)
  }

  const signInResult = await page.evaluate(`(async () => {
    try {
      const response = await fetch('/api/auth/sign-in/email', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: ${JSON.stringify(email)}, password: ${JSON.stringify(password)} })
      })
      return { status: response.status, cookieVisible: document.cookie.includes('session_token=') }
    } catch (error) {
      return { status: 0, failure: error instanceof TypeError ? 'network' : 'browser', origin: location.origin, ready: document.readyState }
    }
  })()`)
  if (signInResult.status !== 200 || signInResult.cookieVisible) {
    throw new Error(`Chromium Better Auth sign-in failed (HTTP ${signInResult.status}, ${signInResult.cookieVisible ? "script-readable cookie" : signInResult.failure ?? "response"}; origin ${signInResult.origin ?? "unknown"}; network ${page.networkFailures.slice(-4).join(",") || "none"}).`)
  }

  const profileStatus = await page.evaluate(`(async () => {
    const response = await fetch('/test-only/active-profile/${profileId}', {
      method: 'POST',
      credentials: 'include'
    })
    return response.status
  })()`)
  if (profileStatus !== 204) throw new Error(`Browser session could not select its synthetic profile (HTTP ${profileStatus}).`)

  if (useLibraryUi) {
    const started = await page.evaluate("typeof window.startPrivateJellyfinLibrarySmoke === 'function' && (window.startPrivateJellyfinLibrarySmoke(), true)")
    if (!started) throw new Error("The built private Library UI did not expose its test-only start hook.")
    const libraryProbe = await page.evaluate(`(async () => {
      const response = await fetch('/v1/profiles/${profileId}/jellyfin/library', { credentials: 'include' })
      const data = await response.json().catch(() => ({}))
      return { status: response.status, state: data.state ?? 'unknown', items: Array.isArray(data.items) ? data.items.length : 0 }
    })()`)
    if (libraryProbe.status !== 200 || libraryProbe.state !== "ready" || libraryProbe.items < 1) {
      throw new Error(`The private Library API fixture was not ready (HTTP ${libraryProbe.status}, state ${libraryProbe.state}, items ${libraryProbe.items}).`)
    }
    try {
      await page.waitFor(
        `[...document.querySelectorAll('button')].some((button) => button.textContent.includes('Play'))`,
        "the real React Library Play control",
      )
    } catch {
      const visibleText = await page.evaluate("document.body.innerText.slice(0, 300)").catch(() => "page unavailable")
      throw new Error(`The real React Library Play control did not render; visible state: ${visibleText}`)
    }
    const clicked = await page.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent.includes('Play'))
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!clicked) throw new Error("Chromium could not click the Library Play control.")
  } else {
    await page.evaluate(`(() => {
      const video = document.querySelector('video')
      video.src = ${JSON.stringify(mediaPath)}
      return video.play()
    })()`)
  }
  await page.waitFor(
    `(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && !video.paused && video.videoWidth > 0 && video.currentTime > 0.5 })()`,
    useLibraryUi ? "Chromium decode and playback after clicking the React Library control" : "Chromium decode and playback from the authenticated Jellyfin fixture",
    30_000,
  )
  if (useLibraryUi && !await page.evaluate(`document.body.innerText.includes('Playing ') && document.body.innerText.includes('private Jellyfin trial')`)) {
    throw new Error("The React Library did not show its private-trial playback state.")
  }
  const beforeSeek = await page.evaluate("document.querySelector('video').currentTime")
  await page.evaluate("document.querySelector('video').currentTime = 10")
  await page.waitFor("document.querySelector('video').currentTime >= 9.5", "authenticated media seek", 10_000)
  const afterSeek = await page.evaluate("document.querySelector('video').currentTime")
  if (afterSeek < 9.5 || afterSeek <= beforeSeek + 2) throw new Error("Chromium did not seek the authenticated fixture video.")
  if (useLibraryUi) {
    await page.evaluate("document.querySelector('video').pause()")
    const progressUrl = (id) => `/private/jellyfin/${encodeURIComponent(id)}/${encodeURIComponent(itemId)}/progress`
    const savedA = await page.waitFor(`(async () => {
      const response = await fetch(${JSON.stringify(progressUrl(profileId))}, { credentials: 'include' })
      const data = await response.json().catch(() => ({}))
      return response.ok && data.item && data.item.positionMs >= 9500 ? data.item.positionMs : 0
    })()`, "profile A's saved Jellyfin progress", 10_000)
    const unauthorizedB = await page.evaluate(`(async () => {
      const response = await fetch(${JSON.stringify(progressUrl(secondProfileId))}, {
        method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Synthetic Resume Fixture', positionMs: 25000, durationMs: 30000,
          checkpointSessionId: 'foreign-profile-attempt', checkpointSequence: 1,
          checkpointUpdatedAt: new Date().toISOString()
        })
      })
      return response.status
    })()`)
    if (unauthorizedB !== 403) throw new Error("An active profile could write progress for a different Streamspace profile.")

    const activeB = await page.evaluate("(async () => { const response = await fetch('/test-only/active-profile/" + secondProfileId + "', { method: 'POST', credentials: 'include' }); return response.status })()")
    if (activeB !== 204) throw new Error("The disposable session could not select profile B.")
    const progressPathB = progressUrl(secondProfileId)
    const initialB = await page.evaluate("(async () => { const response = await fetch(" + JSON.stringify(progressPathB) + ", { credentials: 'include' }); const data = await response.json().catch(() => ({})); return { status: response.status, item: data.item ?? null } })()")
    if (initialB.status !== 200 || initialB.item !== null) throw new Error("Profile B did not start with an independent empty Jellyfin progress record.")

    const reopenLibrary = async (id, label) => {
      const priorLoad = page.loadEventCount
      const target = new URL("/dev/private-jellyfin-library-smoke.html?profileId=" + encodeURIComponent(id), origin).toString()
      const navigation = await page.send("Page.navigate", { url: target })
      if (navigation.errorText) throw new Error("Chromium could not reload the private Library for " + label + ".")
      await page.waitForLoadAfter(priorLoad, label)
      await page.waitFor("document.readyState === 'complete' && typeof window.startPrivateJellyfinLibrarySmoke === 'function'", label + " Library page")
      await page.evaluate("window.startPrivateJellyfinLibrarySmoke()")
      await page.waitFor("[...document.querySelectorAll('button')].some((button) => button.textContent.includes('Play'))", label + " Library Play control")
    }
    const clickAndDecode = async (label, minimumTime) => {
      const clicked = await page.evaluate("(() => { const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent.includes('Play')); if (!button || button.disabled) return false; button.click(); return true })()")
      if (!clicked) throw new Error("The real Library Play control did not respond for " + label + ".")
      const expression = "(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && video.videoWidth > 0 && !video.paused && video.currentTime >= " + minimumTime + " })()"
      await page.waitFor(expression, label + " decoded video and resume", 30_000)
      return page.evaluate("document.querySelector('video').currentTime")
    }

    await reopenLibrary(secondProfileId, "profile B")
    await clickAndDecode("profile B playback", 0.5)
    await page.evaluate("document.querySelector('video').currentTime = 20")
    await page.waitFor("document.querySelector('video').currentTime >= 19.5", "profile B's distinct seek")
    await page.evaluate("document.querySelector('video').pause()")
    await page.waitFor("(async () => { const response = await fetch(" + JSON.stringify(progressPathB) + ", { credentials: 'include' }); const data = await response.json().catch(() => ({})); return response.ok && data.item && data.item.positionMs >= 19500 })()", "profile B's Library-saved progress", 10_000)
    const savedB = await page.evaluate("(async () => { const response = await fetch(" + JSON.stringify(progressPathB) + ", { credentials: 'include' }); const data = await response.json().catch(() => ({})); return response.ok ? data.item : null })()")
    if (!savedB || savedB.positionMs < 19500 || savedB.positionMs > 22000) throw new Error("Profile B's real Library playback did not persist its distinct position.")
    const hiddenA = await page.evaluate("(async () => { const response = await fetch(" + JSON.stringify(progressUrl(profileId)) + ", { credentials: 'include' }); return response.status })()")
    if (hiddenA !== 403) throw new Error("Profile B could read Profile A's Jellyfin progress.")

    const activeAAgain = await page.evaluate("(async () => { const response = await fetch('/test-only/active-profile/" + profileId + "', { method: 'POST', credentials: 'include' }); return response.status })()")
    if (activeAAgain !== 204) throw new Error("The disposable session could not switch back to profile A.")
    await reopenLibrary(profileId, "profile A after reload")
    const resumedA = await clickAndDecode("profile A resume after reload", 9.2)
    if (resumedA > 15) throw new Error("Profile A resumed beyond its own saved checkpoint.")
    const aStillSaved = await page.evaluate("(async () => { const response = await fetch(" + JSON.stringify(progressUrl(profileId)) + ", { credentials: 'include' }); const data = await response.json().catch(() => ({})); return response.ok ? data.item : null })()")
    if (!aStillSaved || aStillSaved.positionMs < 9500 || aStillSaved.positionMs < savedA - 500 || aStillSaved.positionMs > 15_000) {
      throw new Error("Profile A's saved position changed when Profile B watched the same item.")
    }

    const activeBAgain = await page.evaluate("(async () => { const response = await fetch('/test-only/active-profile/" + secondProfileId + "', { method: 'POST', credentials: 'include' }); return response.status })()")
    if (activeBAgain !== 204) throw new Error("The disposable session could not select profile B for its resume check.")
    await reopenLibrary(secondProfileId, "profile B after reload")
    const resumedB = await clickAndDecode("profile B resume after reload", 19.2)
    if (resumedB > 27) throw new Error("Profile B resumed beyond its own saved checkpoint.")
    const hiddenBAfterResume = await page.evaluate("(async () => { const response = await fetch(" + JSON.stringify(progressUrl(profileId)) + ", { credentials: 'include' }); return response.status })()")
    if (hiddenBAfterResume !== 403) throw new Error("Profile B could read Profile A's progress after resuming.")
    const activeAForStaleCheck = await page.evaluate("(async () => { const response = await fetch('/test-only/active-profile/" + profileId + "', { method: 'POST', credentials: 'include' }); return response.status })()")
    if (activeAForStaleCheck !== 204) throw new Error("The disposable session could not return to profile A for its stale-write check.")
    const staleStatus = await page.evaluate(`(async () => {
      const response = await fetch(${JSON.stringify(progressUrl(profileId))}, {
        method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Synthetic Resume Fixture', positionMs: 1000, durationMs: 30000,
          checkpointSessionId: 'stale-checkpoint', checkpointSequence: 1,
          checkpointUpdatedAt: new Date(Date.now() - 120000).toISOString()
        })
      })
      return response.status
    })()`)
    if (staleStatus !== 409) throw new Error("A stale Jellyfin progress update was not rejected.")
    console.log(`PASS profile-scoped Jellyfin resume: profile A saved/resumed at ${Math.round(resumedA)}s, profile B independently saved at ${Math.round(savedB.positionMs / 1000)}s, A's saved checkpoint remained at ${Math.round(aStillSaved.positionMs / 1000)}s; foreign-profile write returned 403 and stale checkpoint returned 409.`)
  }
  if (!page.mediaResponses.some((status) => status === 200 || status === 206)) {
    throw new Error("Chromium did not receive the synthetic media response.")
  }

  const signOutStatus = await page.evaluate(`(async () => {
    const response = await fetch('/api/auth/sign-out', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
    if (!response.ok) return response.status
    if (document.cookie.includes('session_token=')) throw new Error('Session cookie remained script-readable after sign-out')
    return response.status
  })()`)
  if (signOutStatus !== 200) throw new Error(`Chromium Better Auth sign-out failed with HTTP ${signOutStatus}.`)
  const rangeAfterSignOut = await page.evaluate(`(async () => {
    const response = await fetch(${JSON.stringify(mediaPath)}, {
      credentials: 'include',
      headers: { range: 'bytes=0-1023' }
    })
    return response.status
  })()`)
  if (rangeAfterSignOut !== 401 || !page.mediaResponses.includes(401) || page.mediaResponses.filter((status) => status === 200 || status === 206).length < 1) {
    throw new Error("Chromium's post-sign-out media request was not denied.")
  }
  console.log(`PASS Chromium cookie jar: Better Auth login, ${useLibraryUi ? 'React Library Play click, ' : ''}decoded Jellyfin fixture, seek (${beforeSeek.toFixed(1)}s → ${afterSeek.toFixed(1)}s), sign-out, and denied subsequent Range.`)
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
