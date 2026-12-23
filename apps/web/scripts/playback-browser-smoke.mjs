import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import net from "node:net"

const appDir = new URL("../", import.meta.url).pathname
const tempDir = mkdtempSync(join(tmpdir(), "streamspace-browser-playback-"))
const tlsKey = join(tempDir, "local.key")
const tlsCert = join(tempDir, "local.crt")
const browserProfile = join(tempDir, "browser")
const origin = process.env.STREAMSPACE_AUTH_BROWSER_ORIGIN ?? "https://streamspace.test:3000"
const children = []

function run(command, args, options = {}) {
  return spawn(command, args, { stdio: "inherit", ...options })
}

function requireCommand(command, args = ["--version"]) {
  const result = spawnSync(command, args, { encoding: "utf8" })
  if (result.status !== 0) {
    const reason = result.error?.message ?? `command exited with status ${result.status}`
    throw new Error(`${command} is required for the browser playback smoke (${reason}).`)
  }
}

function findBrowser() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN
  for (const candidate of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    const result = spawnSync("which", [candidate], { encoding: "utf8" })
    if (result.status === 0) return result.stdout.trim()
  }
  throw new Error("A Chrome or Chromium browser is required for the browser playback smoke.")
}

async function waitForPort(port, child, label) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${label} exited before becoming ready.`)
    const connected = await new Promise((resolve) => {
      const socket = net.connect(port, "127.0.0.1")
      socket.once("connect", () => {
        socket.destroy()
        resolve(true)
      })
      socket.once("error", () => resolve(false))
    })
    if (connected) return
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`${label} did not listen on port ${port}.`)
}

async function waitForDevTools(port, child) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("Chrome exited before DevTools became ready.")
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (response.ok) return
    } catch {
      // The local browser is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error("Chrome DevTools did not become ready.")
}

class DevToolsPage {
  nextId = 0
  pending = new Map()
  requestUrls = []
  requestEvents = []
  responseEvents = []
  runtimeExceptions = []
  failedRequests = []
  requestById = new Map()

  constructor(socket) {
    this.socket = socket
    listenToWebSocket(socket, "message", (event) => {
      const message = JSON.parse(event.data)
      if (message.method === "Network.requestWillBeSent") {
        this.requestUrls.push(message.params.request.url)
        this.requestById.set(message.params.requestId, message.params.request.url)
        this.requestEvents.push({ method: message.params.request.method, url: message.params.request.url })
      }
      if (message.method === "Network.responseReceived") {
        this.responseEvents.push({
          status: message.params.response.status,
          url: message.params.response.url,
          headers: message.params.response.headers,
        })
      }
      if (message.method === "Runtime.exceptionThrown") {
        const exception = message.params.exceptionDetails
        this.runtimeExceptions.push({
          text: String(exception?.text ?? "Browser runtime exception").slice(0, 160),
          url: exception?.url ? safePageUrl(exception.url) : undefined,
        })
        this.runtimeExceptions = this.runtimeExceptions.slice(-5)
      }
      if (message.method === "Network.loadingFailed") {
        const url = this.requestById.get(message.params.requestId)
        this.failedRequests.push({
          url: url ? safePageUrl(url) : "unknown request",
          error: String(message.params.errorText ?? "request failed").slice(0, 100),
        })
        this.failedRequests = this.failedRequests.slice(-5)
        this.requestById.delete(message.params.requestId)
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
    let result
    try {
      result = await this.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      })
    } catch (error) {
      const safeExpression = expression.replace(/[0-9a-f-]{36}/gi, "[fixture-id]").slice(0, 140)
      throw new Error(`Browser expression failed (${safeExpression}): ${error instanceof Error ? error.message : String(error)}`)
    }
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    }
    return result.result?.value
  }

  async waitFor(expression, label, timeout = 20_000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const ready = await this.evaluate(expression)
      if (ready) return ready
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    let pageState = "unavailable"
    try {
      pageState = await this.evaluate(`JSON.stringify({ url: location.origin + location.pathname, title: document.title, readyState: document.readyState, bodyText: (document.body?.innerText ?? '').slice(0, 180), searchInput: Boolean(document.querySelector('input[aria-label="Search or paste a link"]')) })`)
    } catch {
      // Keep the original timeout as the primary failure if the page disappeared.
    }
    throw new Error(`Timed out waiting for ${label}. Page state: ${pageState}. Recent browser exceptions: ${JSON.stringify(this.runtimeExceptions)}. Recent failed requests: ${JSON.stringify(this.failedRequests)}.`)
  }

  async close() {
    this.socket.close()
  }
}

function safePageUrl(value) {
  try {
    const url = new URL(value)
    return url.origin
  } catch {
    return "invalid URL"
  }
}

async function openPage(
  devToolsPort,
  pageUrl = `${origin}/playback-smoke.html?tls=1`,
  expectedReadyExpression = `Boolean(document.querySelector('input[aria-label="Search or paste a link"]'))`,
  expectedReadyLabel = "the Streamspace smoke page",
) {
  const response = await fetch(
    `http://127.0.0.1:${devToolsPort}/json/new?${encodeURIComponent(pageUrl)}`,
    { method: "PUT" },
  )
  if (!response.ok) throw new Error("Chrome could not create a playback smoke tab.")
  const target = await response.json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = () => reject(new Error("Chrome DevTools connection failed."))
  })
  const page = new DevToolsPage(socket)
  await page.send("Page.enable")
  await page.send("Network.enable")
  await page.send("Runtime.enable")
  await page.waitFor("document.readyState === 'complete'", expectedReadyLabel)
  if (expectedReadyExpression) await page.waitFor(expectedReadyExpression, expectedReadyLabel)
  return page
}

function listenToWebSocket(socket, eventName, listener) {
  if (typeof socket.addEventListener === "function") {
    socket.addEventListener(eventName, listener)
  } else {
    socket[`on${eventName}`] = listener
  }
}

async function searchForFixture(page) {
  await page.evaluate(`(() => {
    const input = document.querySelector('input[aria-label="Search or paste a link"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, 'local playback smoke')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await page.waitFor(
    `Boolean([...document.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'Open Local Playback Smoke Series details'))`,
    "the synthetic title search result",
  )
  await page.evaluate(`[...document.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'Open Local Playback Smoke Series details').click()`)
  await page.waitFor(
    `Boolean(document.querySelector('[data-video-id="local-playback-smoke-episode"]'))`,
    "the synthetic episode",
  )
  await page.evaluate(`document.querySelector('[data-video-id="local-playback-smoke-episode"]').click()`)
  await page.waitFor("Boolean(document.querySelector('[data-source-provider]'))", "the add-on source list")
}

async function selectSource(page, name) {
  await page.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((candidate) => candidate.getAttribute('aria-label') === ${JSON.stringify(`Play ${name}`)})
    if (!button) throw new Error('Expected synthetic source was not listed.')
    button.click()
  })()`)
}

async function testPlayableSource(port) {
  const page = await openPage(port)
  try {
    await searchForFixture(page)
    await selectSource(page, "Generated H.264/AAC HTTPS fixture")
    await page.waitFor(
      `(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && !video.paused && video.videoWidth > 0 && video.currentTime > 0.4 })()`,
      "H.264/AAC decode and playback in the Streamspace player",
      30_000,
    )
    const beforeSeek = await page.evaluate("document.querySelector('video').currentTime")
    const directOrigin = await page.evaluate("new URL(document.querySelector('video').currentSrc).origin")
    if (directOrigin !== "https://media.streamspace.test:3001") {
      throw new Error("The player did not load the fixture directly from its source origin.")
    }
    await page.evaluate(`(() => {
      const seek = document.querySelector('input[aria-label="Seek"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(seek, '10')
      seek.dispatchEvent(new Event('input', { bubbles: true }))
      seek.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await page.waitFor("document.querySelector('video').currentTime >= 9.5", "the player seek", 10_000)
    const afterSeek = await page.evaluate("document.querySelector('video').currentTime")
    if (afterSeek < 9.5 || afterSeek <= beforeSeek + 2) {
      throw new Error("The player seek did not move the media to the requested position.")
    }
    console.log(`PASS Chromium Streamspace player: direct HTTPS decode, playback, seek (${beforeSeek.toFixed(1)}s → ${afterSeek.toFixed(1)}s).`)
  } finally {
    await page.close()
  }
}

async function testJellyfinBackedSource(port) {
  const page = await openPage(port)
  try {
    const eventStart = page.requestEvents.length
    await openJellyfinFixturePlayer(page)
    const sourceUrl = await page.evaluate("document.querySelector('video').currentSrc")
    const parsedSource = new URL(sourceUrl)
    if (parsedSource.origin !== origin || parsedSource.pathname !== "/__fixture/jellyfin/fixture.mp4" || parsedSource.search) {
      throw new Error("The selected Jellyfin fixture did not resolve to the fixed local bridge URL.")
    }
    if (page.requestUrls.some((value) => {
      const url = new URL(value)
      return url.hostname === "127.0.0.1" && url.pathname.startsWith("/Videos/")
    })) {
      throw new Error("The browser attempted to contact Jellyfin directly instead of using the credential-holding test bridge.")
    }

    const beforeSeek = await page.evaluate("document.querySelector('video').currentTime")
    await page.evaluate(`(() => {
      const seek = document.querySelector('input[aria-label="Seek"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(seek, '4')
      seek.dispatchEvent(new Event('input', { bubbles: true }))
      seek.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await page.waitFor("document.querySelector('video').currentTime >= 3.5", "Jellyfin-backed media seek", 10_000)
    const afterSeek = await page.evaluate("document.querySelector('video').currentTime")
    if (afterSeek < 3.5 || afterSeek <= beforeSeek + 1) {
      throw new Error("The Jellyfin-backed source did not seek to the selected position.")
    }

    const requests = page.requestEvents.slice(eventStart).map((event) => new URL(event.url))
    const bridgeRequested = requests.some(
      (url) => url.origin === origin && url.pathname === "/__fixture/jellyfin/fixture.mp4" && !url.search,
    )
    const rangeReceived = page.responseEvents.some((event) => {
      const url = new URL(event.url)
      const headers = new Map(Object.entries(event.headers).map(([name, value]) => [name.toLowerCase(), value]))
      return url.origin === origin &&
        url.pathname === "/__fixture/jellyfin/fixture.mp4" &&
        event.status === 206 &&
        Boolean(headers.get("content-range")) &&
        headers.get("x-playback-smoke-upstream") === "disposable-jellyfin"
    })
    if (!bridgeRequested || !rangeReceived) {
      throw new Error("The browser did not receive a ranged HTTP 206 from the fixed Jellyfin test bridge.")
    }

    const profileOne = "local-playback-smoke-profile"
    const profileTwo = "local-playback-smoke-profile-two"
    await saveFixturePosition(page, profileOne, 8)
    await page.evaluate("location.reload()")
    await page.waitFor("Boolean(document.querySelector('input[aria-label=\"Search or paste a link\"]'))", "Streamspace to reload after saving profile one")
    await openJellyfinFixturePlayer(page)
    await assertFixtureResume(page, profileOne, 8)

    await selectProfile(page, "Fixture Profile", "Fixture Profile Two")
    await openJellyfinFixturePlayer(page)
    const profileTwoStart = await page.evaluate("document.querySelector('video').currentTime")
    if (profileTwoStart > 2.5) {
      throw new Error(`Profile Two inherited Profile One's PostgreSQL checkpoint (${profileTwoStart.toFixed(1)}s).`)
    }
    await saveFixturePosition(page, profileTwo, 17)
    await page.evaluate("location.reload()")
    await page.waitFor("Boolean(document.querySelector('input[aria-label=\"Search or paste a link\"]'))", "Streamspace to reload after saving profile two")
    await openJellyfinFixturePlayer(page)
    await assertFixtureResume(page, profileTwo, 17)

    await selectProfile(page, "Fixture Profile Two", "Fixture Profile")
    await openJellyfinFixturePlayer(page)
    await assertFixtureResume(page, profileOne, 8)
    const positions = await page.evaluate(`Promise.all([
      fetch('https://api.streamspace.test:3003/v1/profiles/${profileOne}/progress/local-playback-smoke-episode').then((response) => response.json()).then((payload) => payload.item.positionMs),
      fetch('https://api.streamspace.test:3003/v1/profiles/${profileTwo}/progress/local-playback-smoke-episode').then((response) => response.json()).then((payload) => payload.item.positionMs),
    ])`)
    if (positions[0] < 7_000 || positions[0] > 10_000 || positions[1] < 16_000 || positions[1] > 20_000 || positions[1] - positions[0] < 5_000) {
      throw new Error("The PostgreSQL-backed fixture did not retain distinct resume positions for both profiles.")
    }
    console.log(
      `PASS Chromium Streamspace player: decoded and sought Jellyfin H.264/AAC media (${beforeSeek.toFixed(1)}s → ${afterSeek.toFixed(1)}s), then reloaded with separate PostgreSQL-backed profile resumes (${Math.round(positions[0] / 1000)}s and ${Math.round(positions[1] / 1000)}s). Media used the test-only bridge, not direct browser-to-Jellyfin delivery.`,
    )
  } finally {
    await page.close()
  }
}

async function testPrivateRootApp(port) {
  const seerrLive = process.env.STREAMSPACE_AUTH_BROWSER_SEERR_MODE === "live"
  const libraryTitle = process.env.STREAMSPACE_AUTH_BROWSER_LIBRARY_TITLE ?? "Profile A Fixture"
  const seerrCheckpoint = (label) => {
    if (seerrLive) console.log(`SAFE SEERR BROWSER CHECKPOINT: ${label}`)
  }
  const page = await openPage(
    port,
    `${origin}/`,
    "Boolean(document.querySelector('#auth-email') && document.querySelector('#auth-password'))",
    "the built Streamspace root app",
  )
  try {
    await page.waitFor("Boolean(document.querySelector('#auth-email') && document.querySelector('#auth-password') && !document.querySelector('#auth-email').disabled)", "the ready Streamspace sign-in form")
    seerrCheckpoint("root-sign-in-form-ready")
    const email = process.env.STREAMSPACE_AUTH_BROWSER_EMAIL
    const password = process.env.STREAMSPACE_AUTH_BROWSER_PASSWORD
    if (!email || !password) throw new Error("Disposable root-app sign-in inputs were not provided.")
    await page.evaluate(`(() => {
      const set = (selector, value) => {
        const input = document.querySelector(selector)
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
      }
      set('#auth-email', ${JSON.stringify(email)})
      set('#auth-password', ${JSON.stringify(password)})
      document.querySelector('form')?.requestSubmit()
    })()`)
    seerrCheckpoint("root-sign-in-submitted")
    await page.waitFor("Boolean(document.querySelector('[data-section=library]') && !document.querySelector('#auth-email'))", "the authenticated Streamspace root app", 20_000)
    console.log("PASS root app sign-in: real Streamspace entry accepted the disposable Better Auth account.")
    seerrCheckpoint("root-sign-in-complete")

    await page.waitFor(
      "Boolean(document.querySelector('[aria-label^=\"Switch profile, current profile\"]'))",
      "the authenticated app's active profile switcher",
      20_000,
    )
    seerrCheckpoint("root-profile-switcher-ready")
    const initialProfile = await page.evaluate("document.querySelector('[aria-label^=\"Switch profile, current profile\"]')?.getAttribute('aria-label')")
    const profileOneName = "Fixture Profile"
    const profileTwoName = "Fixture Profile Two"
    if (initialProfile !== `Switch profile, current profile ${profileOneName}`) {
      const currentName = String(initialProfile ?? "").replace("Switch profile, current profile ", "")
      if (!currentName) throw new Error("The authenticated app did not expose its active profile.")
      seerrCheckpoint("root-profile-switch-start")
      await selectProfile(page, currentName, profileOneName)
      seerrCheckpoint("root-profile-switch-complete")
    }
    if (process.env.STREAMSPACE_AUTH_BROWSER_SEERR_MODE === "live") {
      console.log("SAFE SEERR BROWSER CHECKPOINT: root-profile-ready")
    }

    if (process.env.STREAMSPACE_AUTH_BROWSER_SEERR_FIXTURE === "1" || process.env.STREAMSPACE_AUTH_BROWSER_SEERR_MODE === "live") {
      await testSeerrInRootApp(page, profileOneName, profileTwoName)
    }
    if (process.env.STREAMSPACE_AUTH_BROWSER_SEERR_ONLY === "1") {
      await page.evaluate("document.querySelector('[data-section=discover]')?.click()")
      await page.waitFor("document.querySelector('[data-section=discover]')?.getAttribute('aria-current') === 'page' && document.querySelector('h1')?.textContent === 'Streaming'", "ordinary Streaming after the Seerr flow")
      seerrCheckpoint("streaming-after-seerr")
      await page.evaluate("document.querySelector('[aria-label^=\\\"Switch profile, current profile\\\"]')?.click()")
      await page.waitFor("Boolean([...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Log out'))", "sign-out after Seerr flow")
      seerrCheckpoint("signout-menu-ready")
      await page.evaluate("[...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Log out')?.click()")
      await page.waitFor("Boolean(document.querySelector('#auth-email'))", "real Streamspace sign-out after Seerr request")
      seerrCheckpoint("root-signout-complete")
      console.log("PASS normal built Streamspace app: signed in with Better Auth, linked two profiles to separate disposable non-admin Seerr accounts, searched local metadata, confirmed one request, verified per-profile status isolation, and signed out. No external metadata or media acquisition was used.")
      return
    }

    await page.evaluate("document.querySelector('[data-section=discover]')?.click()")
    await page.waitFor("document.querySelector('[data-section=discover]')?.getAttribute('aria-current') === 'page'", "the normal Streaming destination")
    await page.evaluate("document.querySelector('[data-section=library]')?.click()")
    await page.waitFor("document.querySelector('[data-section=library]')?.getAttribute('aria-current') === 'page' && Boolean(document.querySelector('#jellyfin-library-heading'))", "the real Library destination")
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(libraryTitle)})`, "the mapped synthetic Jellyfin title in the real Library")

    const play = await page.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.includes('Play') && candidate.textContent?.includes(${JSON.stringify(process.env.STREAMSPACE_AUTH_BROWSER_LIBRARY_TITLE ?? "Profile A Fixture")}))
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!play) throw new Error("The actual root-app Library did not expose its mapped title Play action.")
    await page.waitFor("(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && !video.paused && video.videoWidth > 0 && video.currentTime > 0.5 })()", "decoded playback from the actual root-app Library", 30_000)
    const mediaUrl = await page.evaluate("document.querySelector('video').currentSrc")
    const parsedMediaUrl = new URL(mediaUrl)
    const expectedMediaPath = `/private/jellyfin/${encodeURIComponent(process.env.STREAMSPACE_AUTH_BROWSER_PROFILE_ID)}/${encodeURIComponent(`jellyfin:${process.env.STREAMSPACE_AUTH_BROWSER_ITEM_ID}`)}`
    if (parsedMediaUrl.origin !== origin || parsedMediaUrl.pathname !== expectedMediaPath || parsedMediaUrl.search) {
      throw new Error("Root-app playback did not use the fixed same-origin private item route.")
    }
    if (page.requestUrls.some((value) => /[?&](?:api_key|token|access_token)=/i.test(value))) {
      throw new Error("The browser requested a media URL with credential-like query parameters.")
    }

    await page.evaluate("document.querySelector('video').currentTime = 10")
    await page.waitFor("document.querySelector('video').currentTime >= 9.5", "Profile One seek")
    await page.evaluate("document.querySelector('video').pause()")
    const progressOnePath = `/private/jellyfin/${encodeURIComponent(process.env.STREAMSPACE_AUTH_BROWSER_PROFILE_ID)}/${encodeURIComponent(`jellyfin:${process.env.STREAMSPACE_AUTH_BROWSER_ITEM_ID}`)}/progress`
    await page.waitFor(`(async () => { const response = await fetch(${JSON.stringify(progressOnePath)}, { credentials: 'include' }); const data = await response.json().catch(() => ({})); return response.ok && data.item && data.item.positionMs >= 9500 })()`, "Profile One's saved checkpoint")

    await selectProfile(page, profileOneName, profileTwoName)
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(libraryTitle)})`, "the same authorized title for Profile Two")
    const playTwo = await page.evaluate(`(() => { const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.includes('Play') && candidate.textContent?.includes(${JSON.stringify(libraryTitle)})); if (!button) return false; button.click(); return true })()`)
    if (!playTwo) throw new Error("Profile Two did not receive the authorized Library title.")
    await page.waitFor("(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && !video.paused && video.videoWidth > 0 && video.currentTime < 2 })()", "Profile Two's independent start position", 30_000)
    await page.evaluate("document.querySelector('video').currentTime = 20")
    await page.waitFor("document.querySelector('video').currentTime >= 19.5", "Profile Two seek")
    await page.evaluate("document.querySelector('video').pause()")
    const profileTwoId = process.env.STREAMSPACE_AUTH_BROWSER_SECOND_PROFILE_ID
    const progressTwoPath = `/private/jellyfin/${encodeURIComponent(profileTwoId)}/${encodeURIComponent(`jellyfin:${process.env.STREAMSPACE_AUTH_BROWSER_ITEM_ID}`)}/progress`
    await page.waitFor(`(async () => { const response = await fetch(${JSON.stringify(progressTwoPath)}, { credentials: 'include' }); const data = await response.json().catch(() => ({})); return response.ok && data.item && data.item.positionMs >= 19500 })()`, "Profile Two's saved checkpoint")

    await page.evaluate("location.reload()")
    await page.waitFor("Boolean(document.querySelector('[data-section=library]'))", "the root app after reload")
    await page.waitFor(`document.querySelector('[aria-label^="Switch profile, current profile"]')?.getAttribute('aria-label') === ${JSON.stringify(`Switch profile, current profile ${profileTwoName}`)}`, "Profile Two restored after reload")
    await page.evaluate("document.querySelector('[data-section=library]')?.click()")
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(libraryTitle)})`, "Library after reload")
    const playResumeB = await page.evaluate(`(() => { const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.includes('Play') && candidate.textContent?.includes(${JSON.stringify(libraryTitle)})); if (!button) return false; button.click(); return true })()`)
    if (!playResumeB) throw new Error("The reloaded root Library did not expose Profile Two playback.")
    await page.waitFor("(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && video.currentTime >= 19.2 })()", "Profile Two resume after reload", 30_000)

    await selectProfile(page, profileTwoName, profileOneName)
    await page.evaluate("document.querySelector('[data-section=library]')?.click()")
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(libraryTitle)})`, "Profile One Library after profile switch")
    const playResumeA = await page.evaluate(`(() => { const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.includes('Play') && candidate.textContent?.includes(${JSON.stringify(libraryTitle)})); if (!button) return false; button.click(); return true })()`)
    if (!playResumeA) throw new Error("Profile One Library did not expose playback after switching back.")
    await page.waitFor("(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && video.currentTime >= 9.2 && video.currentTime < 15 })()", "Profile One's separate resume after reload", 30_000)

    const publicOrigin = process.env.STREAMSPACE_AUTH_BROWSER_PUBLIC_ORIGIN
    if (!publicOrigin) throw new Error("The disposable public entry origin was not provided.")
    await page.send("Page.navigate", { url: `${publicOrigin}/` })
    await page.waitFor("Boolean(document.querySelector('[data-section=discover]') && !document.querySelector('#auth-email'))", "the same account on the ordinary public app entry", 20_000)
    await page.evaluate("document.querySelector('[data-section=discover]')?.click()")
    await page.waitFor("document.querySelector('[data-section=discover]')?.getAttribute('aria-current') === 'page' && document.querySelector('h1')?.textContent === 'Streaming'", "normal Streaming navigation on the public entry")
    await page.send("Page.navigate", { url: `${origin}/` })
    await page.waitFor("Boolean(document.querySelector('[data-section=library]') && !document.querySelector('#auth-email'))", "the authenticated private entry after public navigation", 20_000)

    await page.evaluate(`(() => document.querySelector('[aria-label^="Switch profile, current profile"]')?.click())()`)
    await page.waitFor("Boolean([...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Log out'))", "the profile menu sign-out action")
    await page.evaluate("[...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Log out')?.click()")
    await page.waitFor("Boolean(document.querySelector('#auth-email'))", "sign-out to the real sign-in screen")
    await page.send("Page.navigate", { url: `${origin}/` })
    await page.waitFor("Boolean(document.querySelector('#auth-email'))", "private entry after public sign-out")
    const afterSignOutPath = `/private/jellyfin/${encodeURIComponent(process.env.STREAMSPACE_AUTH_BROWSER_PROFILE_ID)}/${encodeURIComponent(`jellyfin:${process.env.STREAMSPACE_AUTH_BROWSER_ITEM_ID}`)}`
    const afterSignOut = await page.evaluate(`fetch(${JSON.stringify(afterSignOutPath)}, { credentials: 'include', headers: { range: 'bytes=0-31' } }).then((response) => response.status)`)
    if (afterSignOut !== 401) throw new Error("The private Range path remained available after signing out.")

    console.log("PASS real Streamspace root app: signed-in navigation reached Streaming and Library; both mapped profiles played the same generated H.264/AAC Jellyfin title, sought to distinct positions and resumed after reload; sign-out denied a later private Range request. This is a disposable Chromium/loopback test, not a physical iPhone or production-network check.")
  } finally {
    await page.close()
  }
}

async function testSeerrInRootApp(page, profileOneName, profileTwoName) {
  const profileOneId = process.env.STREAMSPACE_AUTH_BROWSER_PROFILE_ID
  const profileTwoId = process.env.STREAMSPACE_AUTH_BROWSER_SECOND_PROFILE_ID
  const live = process.env.STREAMSPACE_AUTH_BROWSER_SEERR_MODE === "live"
  const seerrCheckpoint = (label) => console.log(`SAFE SEERR BROWSER CHECKPOINT: ${label}`)
  await page.evaluate("document.querySelector('[data-section=requests]')?.click()")
  await page.waitFor("document.querySelector('[data-section=requests]')?.getAttribute('aria-current') === 'page' && Boolean(document.querySelector('#seerr-title-search'))", "the real Add to Library destination")
  if (live) {
    seerrCheckpoint("add-to-library-open")
    const linkProfile = async (email, password, profileName) => {
      await page.waitFor("Boolean(document.querySelector('#seerr-link-email') && document.querySelector('#seerr-link-password'))", `${profileName}'s unlinked Seerr form`)
      seerrCheckpoint(profileName === profileOneName ? "profile-one-form-ready" : "profile-two-form-ready")
      await page.evaluate(`(() => {
        const set = (selector, value) => {
          const input = document.querySelector(selector)
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
          setter.call(input, value)
          input.dispatchEvent(new Event('input', { bubbles: true }))
          input.dispatchEvent(new Event('change', { bubbles: true }))
        }
        set('#seerr-link-email', ${JSON.stringify(email)})
        set('#seerr-link-password', ${JSON.stringify(password)})
        document.querySelector('#seerr-link-password').closest('form').requestSubmit()
      })()`)
      seerrCheckpoint(profileName === profileOneName ? "profile-one-link-submitted" : "profile-two-link-submitted")
      await page.waitFor(`document.body.innerText.includes('This profile is linked to Seerr') || [
        'Seerr did not accept those sign-in details. Check them and try again.',
        'Link a non-admin Seerr account. Admin accounts are not accepted for profile requests.',
        'Seerr could not verify this account right now. Try again later.',
        'Seerr account linking failed. Check the connection and try again.',
      ].some((message) => document.body.innerText.includes(message))`, `${profileName}'s server-side Seerr session link`)
      const linkState = await page.evaluate(`(() => {
        const text = document.body.innerText
        if (text.includes('This profile is linked to Seerr')) return 'linked'
        if (text.includes('Seerr did not accept those sign-in details. Check them and try again.')) return 'invalid-credentials'
        if (text.includes('Link a non-admin Seerr account. Admin accounts are not accepted for profile requests.')) return 'not-authorized'
        if (text.includes('Seerr could not verify this account right now. Try again later.')) return 'provider-unavailable'
        return 'link-failed'
      })()`)
      if (linkState !== "linked") throw new Error(`${profileName}'s Seerr link reached safe state ${linkState}.`)
      if (await page.evaluate("document.querySelector('#seerr-link-password') !== null")) {
        throw new Error(`${profileName}'s password field was not cleared after the one-time link exchange.`)
      }
    }
    const profileOneEmail = process.env.STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_ONE_EMAIL
    const profileOnePassword = process.env.STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_ONE_PASSWORD
    const profileTwoEmail = process.env.STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_TWO_EMAIL
    const profileTwoPassword = process.env.STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_TWO_PASSWORD
    const browserFixtureTitle = "Streamspace Browser Disposable Fixture"
    if (![profileOneEmail, profileOnePassword, profileTwoEmail, profileTwoPassword].every(Boolean)) {
      throw new Error("Disposable Seerr browser-link inputs were not provided.")
    }
    const submitSearch = async (query) => {
      await page.evaluate(`(() => {
        const input = document.querySelector('#seerr-title-search')
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, ${JSON.stringify(query)})
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.closest('form').requestSubmit()
      })()`)
    }
    await linkProfile(profileOneEmail, profileOnePassword, profileOneName)
    seerrCheckpoint("profile-one-link")
    if (process.env.STREAMSPACE_AUTH_BROWSER_SEERR_EXPECT_EXISTING === "1") {
      await page.waitFor(`document.body.innerText.includes(${JSON.stringify(browserFixtureTitle)}) && document.body.innerText.includes('Available')`, "the previously requested title imported into the local Radarr fixture")
      await submitSearch(browserFixtureTitle)
      await page.waitFor(`document.body.innerText.includes(${JSON.stringify(browserFixtureTitle)}) && document.body.innerText.includes('Available')`, "the real available status from the imported Radarr file")
      await selectProfile(page, profileOneName, profileTwoName)
      await page.evaluate("document.querySelector('[data-section=requests]')?.click()")
      await page.waitFor("document.querySelector('[data-section=requests]')?.getAttribute('aria-current') === 'page' && Boolean(document.querySelector('#seerr-title-search'))", "Add to Library after switching to the separate profile")
      await linkProfile(profileTwoEmail, profileTwoPassword, profileTwoName)
      await page.waitFor("document.body.innerText.includes('This Seerr account has no requests yet.')", "Profile Two's independent empty request list")
      await submitSearch(browserFixtureTitle)
      await page.waitFor(`document.body.innerText.includes(${JSON.stringify(browserFixtureTitle)}) && document.body.innerText.includes('Not Requested')`, "Profile Two's independent status after Profile One's import")
      const existingModePosts = page.requestEvents.filter((event) => event.method === 'POST' && /\/seerr\/requests(?:\?|$)/.test(new URL(event.url).pathname))
      if (existingModePosts.length !== 0) throw new Error("Reading the imported request status unexpectedly submitted another Seerr request.")
      await selectProfile(page, profileTwoName, profileOneName)
      seerrCheckpoint("imported-available-status-and-profile-isolation")
      return
    }
    await page.waitFor("document.body.innerText.includes('This Seerr account has no requests yet.')", "Profile One's own empty request list")
    const beforeSearchPosts = page.requestEvents.filter((event) => event.method === 'POST' && /\/seerr\/requests(?:\?|$)/.test(new URL(event.url).pathname)).length
    await submitSearch(browserFixtureTitle)
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(browserFixtureTitle)}) && document.body.innerText.includes('Not Requested')`, "Profile One's separate browser-flow Seerr search result from local metadata")
    seerrCheckpoint("profile-one-search")
    const afterSearchPosts = page.requestEvents.filter((event) => event.method === 'POST' && /\/seerr\/requests(?:\?|$)/.test(new URL(event.url).pathname)).length
    if (afterSearchPosts !== beforeSearchPosts) throw new Error("The live Seerr UI submitted a request during search.")
    const review = await page.evaluate(`(() => {
      const item = [...document.querySelectorAll('li')].find((candidate) => candidate.querySelector('h2')?.textContent?.trim() === ${JSON.stringify(browserFixtureTitle)})
      const button = [...(item?.querySelectorAll('button') ?? [])].find((candidate) => candidate.textContent?.includes('Review request'))
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!review) throw new Error("The live request review action was missing.")
    seerrCheckpoint("profile-one-review-opened")
    await page.waitFor("document.querySelector('#seerr-confirm-request') && document.body.innerText.includes('This sends one request to Seerr')", "explicit request confirmation")
    seerrCheckpoint("profile-one-confirmation-ready")
    await page.evaluate(`(() => [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === 'Submit request')?.click())()`)
    seerrCheckpoint("profile-one-submit-clicked")
    await page.waitFor(
      "['Seerr accepted the request', 'Seerr rejected this request.', 'Seerr reports this title or season is already requested.', 'The request was not submitted.', 'Could not confirm whether the request was accepted.'].some((message) => document.body.innerText.includes(message))",
      "the disposable Seerr request outcome",
      20_000,
    )
    const requestOutcome = await page.evaluate(`(() => {
      const body = document.body.innerText
      if (body.includes('Seerr accepted the request')) return 'accepted'
      if (body.includes('Seerr rejected this request.')) return 'provider-rejected'
      if (body.includes('Seerr reports this title or season is already requested.')) return 'duplicate'
      if (body.includes('The request was not submitted.')) return 'not-submitted'
      if (body.includes('Could not confirm whether the request was accepted.')) return 'unknown'
      return 'unresolved'
    })()`)
    seerrCheckpoint(`profile-one-request-${requestOutcome}`)
    if (requestOutcome !== "accepted") throw new Error("The disposable Seerr request did not reach the accepted state.")
    seerrCheckpoint("profile-one-request-accepted")
    seerrCheckpoint("profile-one-explicit-request")
    await page.evaluate(`(() => [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.includes('Refresh requests'))?.click())()`)
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(browserFixtureTitle)}) && /Pending Approval|Processing|Available/.test(document.body.innerText)`, "Profile One's real Seerr request status")
    seerrCheckpoint("profile-one-pending-status")

    await selectProfile(page, profileOneName, profileTwoName)
    await page.evaluate("document.querySelector('[data-section=requests]')?.click()")
    await page.waitFor("document.querySelector('[data-section=requests]')?.getAttribute('aria-current') === 'page' && Boolean(document.querySelector('#seerr-title-search'))", "Add to Library after selecting Profile Two")
    await linkProfile(profileTwoEmail, profileTwoPassword, profileTwoName)
    await page.waitFor("document.body.innerText.includes('This Seerr account has no requests yet.')", "Profile Two's separate empty request list")
    await submitSearch(browserFixtureTitle)
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(browserFixtureTitle)}) && document.body.innerText.includes('Not Requested')`, "Profile Two's independent real Seerr search status")
    seerrCheckpoint("profile-two-isolated-status")
    if (page.requestUrls.some((value) => /[?&](?:api_key|token|access_token|session)=/i.test(value))) {
      throw new Error("The browser requested a Seerr URL containing credential-like query parameters.")
    }
    const livePosts = page.requestEvents.filter((event) => event.method === 'POST' && /\/seerr\/requests(?:\?|$)/.test(new URL(event.url).pathname))
    if (livePosts.length !== 1 || !new URL(livePosts[0].url).pathname.includes(`/profiles/${profileOneId}/seerr/requests`)) {
      throw new Error("The browser did not make exactly one explicitly confirmed request for Profile One.")
    }
    seerrCheckpoint("profile-two-checks-complete")
    return
  }
  await page.waitFor("document.body.innerText.includes('Ready to read this profile’s request status')", "the mapped synthetic Seerr profile connection")
  await page.waitFor("document.body.innerText.includes('This Seerr account has no requests yet.')", "the initial empty request list")

  const submitSearch = async (query) => {
    await page.evaluate(`(() => {
      const input = document.querySelector('#seerr-title-search')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, ${JSON.stringify(query)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.closest('form').requestSubmit()
    })()`)
  }
  await submitSearch("synthetic fixture")
  await page.waitFor("document.body.innerText.includes('Profile A Fixture') && document.body.innerText.includes('Not Requested')", "Profile One's synthetic title and initial status")
  if (page.requestEvents.some((event) => event.method === "POST" && /\/seerr\/requests(?:\?|$)/.test(new URL(event.url).pathname))) {
    throw new Error("Searching the real Add to Library screen submitted a request without an explicit action.")
  }
  const foreignProfileStatus = await page.evaluate(`fetch('/v1/profiles/7f9f1140-8092-42b8-bbb8-65f65e50f790/seerr/connection', { credentials: 'include' }).then((response) => response.status)`)
  if (foreignProfileStatus !== 403) throw new Error("The synthetic Seerr fixture did not reject a profile outside the authenticated household.")

  const submitted = await page.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.includes('Simulate request'))
    if (!button) return false
    button.click()
    return true
  })()`)
  if (!submitted) throw new Error("The explicitly labelled synthetic request action was missing.")
  await page.waitFor("document.body.innerText.includes('Queued in the local mock') && document.body.innerText.includes('Pending Approval')", "the explicit synthetic queue state")
  const refresh = await page.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.includes('Refresh status'))
    if (!button) return false
    button.click()
    return true
  })()`)
  if (!refresh) throw new Error("The synthetic request did not expose a status refresh control.")
  await page.waitFor("document.body.innerText.includes('Available') && document.body.innerText.includes('Approved')", "the synthetic queued-to-ready status transition")
  await page.evaluate(`(() => [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.includes('Refresh requests'))?.click())()`)
  await page.waitFor("document.body.innerText.includes('Synthetic test fixture — not a real Seerr request.') && document.body.innerText.includes('Profile A Fixture')", "the profile's synthetic request list")

  await selectProfile(page, profileOneName, profileTwoName)
  await page.evaluate("document.querySelector('[data-section=requests]')?.click()")
  await page.waitFor("document.querySelector('[data-section=requests]')?.getAttribute('aria-current') === 'page' && Boolean(document.querySelector('#seerr-title-search'))", "Add to Library after switching profile")
  if (await page.evaluate("document.body.innerText.includes('Profile A Fixture')")) {
    throw new Error("Profile One's synthetic Seerr state remained visible after switching to Profile Two.")
  }
  await submitSearch("synthetic fixture")
  await page.waitFor("document.body.innerText.includes('Profile A Fixture') && document.body.innerText.includes('Not Requested')", "Profile Two's independent request state")
  await page.evaluate("document.querySelector('[data-section=library]')?.click()")
  await page.waitFor("document.querySelector('[data-section=library]')?.getAttribute('aria-current') === 'page' && document.body.innerText.includes('Profile A Fixture')", "the same pre-seeded Jellyfin title in Profile Two's Library")
  await selectProfile(page, profileTwoName, profileOneName)

  const requestPosts = page.requestEvents.filter((event) => event.method === "POST" && /\/seerr\/requests(?:\?|$)/.test(new URL(event.url).pathname))
  if (requestPosts.length !== 1 || !new URL(requestPosts[0].url).pathname.includes(`/profiles/${profileOneId}/seerr/requests`)) {
    throw new Error(`Expected exactly one explicit Profile One synthetic request, observed ${requestPosts.length}.`)
  }
  if (page.requestUrls.some((value) => /[?&](?:api_key|token|access_token|session)=/i.test(value))) {
    throw new Error("The browser requested a Seerr endpoint containing credential-like query parameters.")
  }
  console.log(`PASS real Better Auth Add to Library: profile authorization, no write on search, one explicit synthetic queue→available transition, and profile-isolated status. The edge fixture made no Seerr call or media acquisition; request was tied to ${profileTwoId === profileOneId ? 'the authorized profile' : 'Profile One'} only.`)
}

async function openJellyfinFixturePlayer(page) {
  await searchForFixture(page)
  await selectSource(page, "Synthetic Jellyfin H.264/AAC via local test bridge")
  await page.waitFor(
    `(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && !video.paused && video.videoWidth > 0 && video.currentTime > 0.4 })()`,
    "generated Jellyfin H.264/AAC media to decode in Streamspace's web player",
    30_000,
  )
}

async function selectProfile(page, currentProfileName, nextProfileName) {
  await page.evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(`[aria-label="Switch profile, current profile ${currentProfileName}"]`)})
    if (!button) throw new Error('The expected fixture profile switcher was unavailable.')
    button.click()
  })()`)
  await page.waitFor("Boolean(document.querySelector('[role=listbox]'))", "the profile choices")
  const targetIsVisible = await page.evaluate(`Boolean([...document.querySelectorAll('[role=option]')].find((candidate) => candidate.querySelector('span > span')?.textContent?.trim() === ${JSON.stringify(nextProfileName)}))`)
  if (!targetIsVisible) {
    await page.evaluate(`(() => {
      const more = [...document.querySelectorAll('button')].find((button) => /^Show \\d+ more profiles$/.test(button.textContent?.trim() ?? ''))
      more?.click()
    })()`)
  }
  await page.waitFor(
    `Boolean([...document.querySelectorAll('[role="option"]')].find((candidate) => candidate.querySelector('span > span')?.textContent?.trim() === ${JSON.stringify(nextProfileName)}))`,
    `${nextProfileName} in the profile switcher`,
  )
  await page.evaluate(`(() => {
    const option = [...document.querySelectorAll('[role="option"]')].find((candidate) => candidate.querySelector('span > span')?.textContent?.trim() === ${JSON.stringify(nextProfileName)})
    if (!option) throw new Error('The requested fixture profile was unavailable.')
    option.click()
  })()`)
  await page.waitFor(
    `Boolean(document.querySelector(${JSON.stringify(`[aria-label="Switch profile, current profile ${nextProfileName}"]`)}))`,
    `${nextProfileName} becoming the active profile`,
  )
}

async function openFixturePlayer(page) {
  await searchForFixture(page)
  await selectSource(page, "Generated H.264/AAC HTTPS fixture")
  await page.waitFor(
    `(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && !video.paused && video.videoWidth > 0 && video.currentTime > 0.4 })()`,
    "the synthetic H.264/AAC clip decoding in the Streamspace player",
    30_000,
  )
}

async function saveFixturePosition(page, profileId, positionSeconds) {
  await page.evaluate(`(() => {
    const video = document.querySelector('video')
    video.currentTime = ${positionSeconds}
  })()`)
  await page.waitFor(
    `document.querySelector('video').currentTime >= ${positionSeconds - 0.2}`,
    `seeking the synthetic clip to ${positionSeconds} seconds`,
  )
  await page.evaluate("document.querySelector('video').pause()")
  const saved = await page.waitFor(
    `fetch('https://api.streamspace.test:3003/v1/profiles/${profileId}/progress/local-playback-smoke-episode').then((response) => response.json()).then((payload) => payload.item && payload.item.positionMs >= ${Math.round((positionSeconds - 0.4) * 1000)})`,
    `the fixture API to store the ${positionSeconds}-second profile checkpoint`,
  )
  if (!saved) throw new Error(`Profile ${profileId} did not save its fixture checkpoint.`)
}

async function assertFixtureResume(page, profileId, expectedSeconds, toleranceSeconds = 2) {
  await page.waitFor(
    `fetch('https://api.streamspace.test:3003/v1/profiles/${profileId}/progress/local-playback-smoke-episode').then((response) => response.json()).then((payload) => payload.item && Math.abs(payload.item.positionMs / 1000 - ${expectedSeconds}) <= ${toleranceSeconds})`,
    `the saved profile ${profileId} checkpoint`,
  )
  await page.waitFor(
    `(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && video.videoWidth > 0 && Math.abs(video.currentTime - ${expectedSeconds}) <= ${toleranceSeconds} })()`,
    "the resumed synthetic clip to load",
    30_000,
  )
  const resumedAt = await page.evaluate("document.querySelector('video').currentTime")
  if (Math.abs(resumedAt - expectedSeconds) > toleranceSeconds) {
    throw new Error(`Profile resume was ${resumedAt.toFixed(1)}s; expected about ${expectedSeconds}s.`)
  }
}

async function testProfileScopedPlaybackResume(port) {
  const page = await openPage(port)
  const profileOne = "local-playback-smoke-profile"
  const profileTwo = "local-playback-smoke-profile-two"
  try {
    await openFixturePlayer(page)
    await saveFixturePosition(page, profileOne, 8)
    await page.evaluate("location.reload()")
    await page.waitFor("Boolean(document.querySelector('input[aria-label=\"Search or paste a link\"]'))", "the reloaded Streamspace app")
    await selectProfile(page, "Fixture Profile", "Fixture Profile Two")
    await openFixturePlayer(page)
    const profileTwoStart = await page.evaluate("document.querySelector('video').currentTime")
    if (profileTwoStart > 2.5) {
      throw new Error(`Profile Two inherited Profile One's saved position (${profileTwoStart.toFixed(1)}s).`)
    }
    await saveFixturePosition(page, profileTwo, 17)

    await page.evaluate("location.reload()")
    await page.waitFor("Boolean(document.querySelector('input[aria-label=\"Search or paste a link\"]'))", "the app reloaded with Profile Two active")
    await openFixturePlayer(page)
    await assertFixtureResume(page, profileTwo, 17)

    await selectProfile(page, "Fixture Profile Two", "Fixture Profile")
    await openFixturePlayer(page)
    await assertFixtureResume(page, profileOne, 8)

    const first = await page.evaluate(`fetch('https://api.streamspace.test:3003/v1/profiles/${profileOne}/progress/local-playback-smoke-episode').then((response) => response.json()).then((payload) => payload.item.positionMs)`)
    const second = await page.evaluate(`fetch('https://api.streamspace.test:3003/v1/profiles/${profileTwo}/progress/local-playback-smoke-episode').then((response) => response.json()).then((payload) => payload.item.positionMs)`)
    if (first < 7_000 || first > 10_000 || second < 16_000 || second > 20_000 || second - first < 5_000) {
      throw new Error("The fixture did not retain distinct saved positions for both profiles.")
    }
    console.log(
      `PASS Chromium Streamspace player: generated H.264/AAC decode, seek and profile-scoped resume across reloads (Profile One ${Math.round(first / 1000)}s; Profile Two ${Math.round(second / 1000)}s). Progress used an in-memory test API fixture, not PostgreSQL or Jellyfin playback.`,
    )
  } finally {
    await page.close()
  }
}

async function testPlayableHlsSource(port) {
  const page = await openPage(port)
  try {
    await page.evaluate("fetch('https://api.streamspace.test:3003/__fixture/reset-progress', { method: 'POST' }).then((response) => { if (!response.ok) throw new Error('Could not reset disposable progress fixture.') })")
    await searchForFixture(page)
    const requestStart = page.requestUrls.length
    await selectSource(page, "Generated H.264/AAC HLS HTTPS fixture")
    await page.waitFor(
      `(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && !video.paused && video.videoWidth > 0 && video.currentTime > 0.4 })()`,
      "HLS H.264/AAC decode and playback in the Streamspace player",
      30_000,
    )
    const beforeSeek = await page.evaluate("document.querySelector('video').currentTime")
    await page.evaluate(`(() => {
      const seek = document.querySelector('input[aria-label="Seek"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(seek, '10')
      seek.dispatchEvent(new Event('input', { bubbles: true }))
      seek.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await page.waitFor("document.querySelector('video').currentTime >= 9.5", "HLS player seek", 10_000)
    const afterSeek = await page.evaluate("document.querySelector('video').currentTime")
    const mediaRequests = page.requestUrls.slice(requestStart).map((url) => new URL(url))
    const playlistRequested = mediaRequests.some(
      (url) => url.origin === "https://media.streamspace.test:3001" && url.pathname === "/fixture.m3u8",
    )
    const segmentRequested = mediaRequests.some(
      (url) => url.origin === "https://media.streamspace.test:3001" && url.pathname.endsWith(".ts"),
    )
    if (!playlistRequested || !segmentRequested) {
      throw new Error(
        "The browser did not request the HLS playlist and media segments directly from the fixture host.",
      )
    }
    if (afterSeek < 9.5 || afterSeek <= beforeSeek + 2) {
      throw new Error("The HLS player seek did not move the media to the requested position.")
    }
    console.log(
      `PASS Chromium Streamspace player: HLS decode and seek (${beforeSeek.toFixed(1)}s → ${afterSeek.toFixed(1)}s); playlist and segments fetched directly from the media fixture origin.`,
    )
  } finally {
    await page.close()
  }
}

async function testMixedContentGuidance(port) {
  const page = await openPage(port)
  try {
    await searchForFixture(page)
    await selectSource(page, "Generated HTTP-only fixture")
    const message = await page.waitFor(
      `(() => { const alert = document.querySelector('[role="alert"]'); return alert?.textContent?.includes('mixed content') ? alert.textContent : false })()`,
      "the player’s mixed-content recovery guidance",
      30_000,
    )
    if (!message.includes("Retry this source") && !message.includes("retry with an HTTPS source")) {
      throw new Error("The mixed-content message did not offer an HTTPS recovery path.")
    }
    if (message.includes("127.0.0.1") || message.includes("3004")) {
      throw new Error("The playback error exposed the fixture source URL.")
    }
    console.log("PASS Chromium Streamspace player: HTTP source on HTTPS app shows mixed-content guidance without exposing its URL.")
  } finally {
    await page.close()
  }
}

async function testJellyfinProfileLibrary(port) {
  const page = await openPage(port)
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 800, deviceScaleFactor: 1, mobile: true })
    await page.evaluate(`document.querySelector('button[data-section="library"]').click()`)
    const profileOneRoute = "/v1/profiles/local-playback-smoke-profile/jellyfin/library"
    const requestDeadline = Date.now() + 5_000
    while (!page.requestUrls.some((value) => new URL(value).pathname === profileOneRoute)) {
      if (Date.now() > requestDeadline) throw new Error("The delayed Profile One library request did not start.")
      await new Promise((resolve) => setTimeout(resolve, 25))
    }

    // Switch before Profile One's deliberately delayed fixture response arrives.
    await selectProfile(page, "Fixture Profile", "Fixture Profile Two")
    await page.waitFor(
      `document.body.innerText.includes('Profile Two Jellyfin Fixture') && !document.body.innerText.includes('Profile One Jellyfin Fixture')`,
      "Profile Two's library while Profile One's response is still pending",
    )
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    if (await page.evaluate("document.body.innerText.includes('Profile One Jellyfin Fixture')")) {
      throw new Error("The late Profile One response reappeared after switching profiles.")
    }

    await selectProfile(page, "Fixture Profile Two", "Fixture Profile Three")
    await page.waitFor(
      "document.body.innerText.includes('The configured Jellyfin library is unavailable.')",
      "the unlinked profile's safe unavailable state",
    )
    if (await page.evaluate("document.body.innerText.includes('Profile One Jellyfin Fixture') || document.body.innerText.includes('Profile Two Jellyfin Fixture')")) {
      throw new Error("A mapped profile's title remained visible after switching to an unmapped profile.")
    }

    await selectProfile(page, "Fixture Profile Three", "Fixture Profile Two")
    await page.waitFor(
      `document.body.innerText.includes('Profile Two Jellyfin Fixture') && !document.body.innerText.includes('Profile One Jellyfin Fixture') && !document.body.innerText.includes('The configured Jellyfin library is unavailable.')`,
      "Profile Two's library to recover without another profile's title",
    )

    const routes = page.requestUrls
      .map((value) => new URL(value).pathname)
      .filter((path) => path.includes("/jellyfin/library"))
    if (
      !routes.includes(profileOneRoute) ||
      !routes.includes("/v1/profiles/local-playback-smoke-profile-two/jellyfin/library") ||
      !routes.includes("/v1/profiles/local-playback-smoke-profile-three/jellyfin/library")
    ) {
      throw new Error("The browser did not request the library route for each active fixture profile.")
    }
    console.log(
      "PASS Chromium Streamspace Library at 320px: late Profile One response stays hidden after switching to Profile Two; unmapped Profile Three clears mapped titles; recovery returns only Profile Two's fixture. Synthetic fixture only; Jellyfin playback not connected.",
    )
  } finally {
    await page.close()
  }
}
async function testSeerrProfileRequests(port) {
  const page = await openPage(port)
  try {
    await page.evaluate("localStorage.removeItem('conduit.last-profile-id'); location.reload()")
    await page.waitFor("Boolean(document.querySelector('[aria-label=\"Switch profile, current profile Fixture Profile\"]'))", "the first fixture profile")
    await page.evaluate(`document.querySelector('[data-section="requests"]')?.click()`)
    await page.waitFor("Boolean(document.querySelector('#seerr-title-search'))", "the Requests search view")
    await page.evaluate(`(() => {
      const input = document.querySelector('#seerr-title-search')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'fixture title')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector('#seerr-title-search').closest('form').requestSubmit()
    })()`)
    await page.waitFor("document.body.innerText.includes('Profile One Request Fixture')", "Profile One synthetic request status")
    if (!(await page.evaluate("document.body.innerText.includes('Not Requested')"))) {
      throw new Error("A search alone changed the synthetic request status.")
    }
    if (page.requestEvents.some((event) => event.method === "POST" && event.url.includes("/seerr/requests"))) {
      throw new Error("A Seerr request was sent without an explicit user action.")
    }
    await page.evaluate(`[...document.querySelectorAll('button')].find((button) => button.textContent?.includes('Simulate request')).click()`)
    await page.waitFor("document.body.innerText.includes('Queued in the local mock')", "explicit local mock request")
    if (!(await page.evaluate("document.body.innerText.includes('Pending Approval')"))) {
      throw new Error("The explicit request did not show its queued status.")
    }
    const duplicateStatus = await page.evaluate(`fetch('https://api.streamspace.test:3003/v1/profiles/local-playback-smoke-profile/seerr/requests', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({mediaId:1,mediaType:'movie'})}).then((response) => response.status)`)
    if (duplicateStatus !== 409) throw new Error(`A duplicate fixture request returned HTTP ${duplicateStatus}, expected 409.`)
    const invalidSeasonStatus = await page.evaluate(`fetch('https://api.streamspace.test:3003/v1/profiles/local-playback-smoke-profile/seerr/requests', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({mediaId:2,mediaType:'tv',seasons:[99]})}).then((response) => response.status)`)
    if (invalidSeasonStatus !== 400) throw new Error(`An invalid season request returned HTTP ${invalidSeasonStatus}, expected 400.`)
    const spoofStatus = await page.evaluate(`fetch('https://api.streamspace.test:3003/v1/profiles/local-playback-smoke-profile/seerr/requests', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({mediaId:2,mediaType:'tv',seasons:[1],userId:999})}).then((response) => response.status)`)
    if (spoofStatus !== 400) throw new Error(`A client-supplied user ID returned HTTP ${spoofStatus}, expected 400.`)
    const forbiddenProfileStatus = await page.evaluate(`fetch('https://api.streamspace.test:3003/v1/profiles/forbidden-fixture-profile/seerr/requests', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({mediaId:1,mediaType:'movie'})}).then((response) => response.status)`)
    if (forbiddenProfileStatus !== 403) throw new Error(`A request for an unselected profile returned HTTP ${forbiddenProfileStatus}, expected 403.`)
    await page.evaluate(`[...document.querySelectorAll('button')].find((button) => button.textContent?.includes('Refresh status')).click()`)
    await page.waitFor("document.body.innerText.includes('Available')", "synthetic queued-to-available status refresh")

    const mockWritesBeforeProfileTwo = page.requestEvents.filter((event) => event.method === "POST" && event.url.includes("/seerr/requests")).length
    if (mockWritesBeforeProfileTwo !== 5) {
      throw new Error(`Expected one UI request plus duplicate, invalid-season, spoof, and forbidden-profile checks before profile switch, saw ${mockWritesBeforeProfileTwo} writes.`)
    }

    await page.evaluate(`document.querySelector('[aria-label^="Switch profile, current profile"]').click()`)
    await page.waitFor("Boolean([...document.querySelectorAll('[role=option]')].find((item) => item.innerText.includes('Fixture Profile Two')))", "Profile Two in the profile switcher")
    await page.evaluate(`[...document.querySelectorAll('[role=option]')].find((item) => item.innerText.includes('Fixture Profile Two')).click()`)
    await page.waitFor("Boolean(document.querySelector('#seerr-title-search'))", "Requests after profile switch")
    if (await page.evaluate("document.body.innerText.includes('Profile One Request Fixture')")) {
      throw new Error("The previous profile’s request result remained visible after switching profiles.")
    }
    await page.evaluate(`(() => {
      const input = document.querySelector('#seerr-title-search')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'fixture title')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.closest('form').requestSubmit()
    })()`)
    await page.waitFor("document.body.innerText.includes('Profile Two Request Fixture')", "Profile Two synthetic request status")
    if (!(await page.evaluate("document.body.innerText.includes('Not Requested')"))) {
      throw new Error("Profile Two inherited Profile One's request status.")
    }
    await page.evaluate(`(() => {
      const input = document.querySelector('#seerr-title-search')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'offline fixture')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.closest('form').requestSubmit()
    })()`)
    await page.waitFor("document.body.innerText.includes('Local unavailable request fixture')", "unavailable synthetic Seerr request result")
    await page.evaluate(`[...document.querySelectorAll('button')].find((button) => button.textContent?.includes('Simulate request')).click()`)
    await page.waitFor("document.body.innerText.includes('not retried')", "ambiguous write outcome guidance")
    const writesAfterUnavailable = page.requestEvents.filter((event) => event.method === "POST" && event.url.includes("/seerr/requests")).length
    await new Promise((resolve) => setTimeout(resolve, 500))
    const writesAfterWait = page.requestEvents.filter((event) => event.method === "POST" && event.url.includes("/seerr/requests")).length
    if (writesAfterUnavailable !== 6 || writesAfterWait !== writesAfterUnavailable) {
      throw new Error(`The unavailable mock write was retried: count was ${writesAfterUnavailable}, then ${writesAfterWait}.`)
    }
    await page.evaluate(`(() => {
      const input = document.querySelector('#seerr-title-search')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'season fixture')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.closest('form').requestSubmit()
    })()`)
    await page.waitFor("document.body.innerText.includes('Local season request fixture')", "synthetic TV season search result")
    await page.evaluate(`[...document.querySelectorAll('input[type=checkbox]')].find((checkbox) => checkbox.closest('label')?.innerText.includes('Season 1')).click()`)
    await page.evaluate(`[...document.querySelectorAll('button')].find((button) => button.textContent?.includes('Simulate selected seasons')).click()`)
    await page.waitFor("document.body.innerText.includes('Queued in the local mock')", "explicit synthetic season request")
    const writeCount = page.requestEvents.filter((event) => event.method === "POST" && event.url.includes("/seerr/requests")).length
    if (writeCount !== 7 || !page.requestEvents.some((event) => event.method === "POST" && event.url.includes("/profiles/local-playback-smoke-profile-two/seerr/requests"))) {
      throw new Error(`Expected one explicit profile-two season write, got ${writeCount} total writes.`)
    }
    console.log("PASS Chromium Add to Library fixture: no write on search; explicit profile-one movie request advances queued→available; duplicate is 409, invalid season and spoofed user ID are 400, forbidden profile is 403; profile two stays unrequested until its explicit season request; unavailable write is not retried. No Seerr service or content was contacted.")
  } finally {
    await page.close()
  }
}

async function testPrimaryDestinations(port) {
  const page = await openPage(port)
  const expected = [
    ["discover", "Streaming"],
    ["library", "Library"],
    ["requests", "Add to Library"],
  ]
  try {
    await page.waitFor("Boolean(document.querySelector('[data-section=\"discover\"]'))", "the primary navigation")
    await page.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 800, deviceScaleFactor: 1, mobile: true })
    const mobile = await page.evaluate(`(() => {
      const nav = document.querySelector('nav[aria-label="Main navigation"]')
      const buttons = [...nav.querySelectorAll('button[data-section]')].slice(0, 3)
      const navRect = nav.getBoundingClientRect()
      return {
        destinations: buttons.map((button) => [button.dataset.section, button.getAttribute('aria-label')]),
        overflow: getComputedStyle(nav).overflowX,
        canScroll: nav.scrollWidth > nav.clientWidth,
        primaryVisible: buttons.every((button) => button.getBoundingClientRect().right <= navRect.right),
      }
    })()`)
    if (JSON.stringify(mobile.destinations) !== JSON.stringify(expected) || mobile.overflow !== "auto" || !mobile.canScroll || !mobile.primaryVisible) {
      throw new Error(`The primary mobile destinations did not fit or scroll as expected: ${JSON.stringify(mobile)}.`)
    }
    for (const [section, label] of expected) {
      await page.evaluate(`document.querySelector('[data-section="${section}"]').click()`)
      await page.waitFor(`document.querySelector('h1')?.textContent === ${JSON.stringify(label)}`, `${label} on mobile`)
    }

    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    const desktop = await page.evaluate(`(() => {
      const nav = document.querySelector('nav[aria-label="Main navigation"]')
      return {
        destinations: [...nav.querySelectorAll('button[data-section]')].slice(0, 3).map((button) => [button.dataset.section, button.getAttribute('aria-label')]),
        direction: getComputedStyle(nav).flexDirection,
      }
    })()`)
    if (JSON.stringify(desktop.destinations) !== JSON.stringify(expected) || desktop.direction !== "column") {
      throw new Error(`The primary desktop destinations were not exposed in the sidebar: ${JSON.stringify(desktop)}.`)
    }
    console.log("PASS Chromium navigation fixture: Streaming, Library, and Add to Library open independently at 320px; the mobile rail scrolls; desktop keeps a vertical sidebar. Synthetic account only.")
  } finally {
    await page.close()
  }
}

let chrome
try {
  const rootApp = process.env.STREAMSPACE_AUTH_BROWSER_USE_ROOT_APP === "1"
  const liveSeerr = process.env.STREAMSPACE_AUTH_BROWSER_SEERR_MODE === "live"
  const seerrCheckpoint = (label) => {
    if (rootApp && liveSeerr) console.log(`SAFE SEERR BROWSER CHECKPOINT: ${label}`)
  }
  if (!rootApp) {
    requireCommand("openssl", ["version"])
    requireCommand("ffmpeg", ["-version"])
  }
  seerrCheckpoint("root-browser-setup-start")
  const browser = findBrowser()
  seerrCheckpoint("root-browser-found")
  if (!rootApp) {
    const cert = spawnSync(
      "openssl",
      [
        "req", "-x509", "-newkey", "rsa:2048", "-keyout", tlsKey, "-out", tlsCert,
        "-days", "1", "-nodes", "-subj", "/CN=localhost", "-addext",
        "subjectAltName=DNS:localhost,IP:127.0.0.1,DNS:streamspace.test,DNS:api.streamspace.test,DNS:addon.streamspace.test,DNS:media.streamspace.test,DNS:insecure-media.streamspace.test",
      ],
      { encoding: "utf8", stdio: "ignore" },
    )
    if (cert.status !== 0) throw new Error("Could not create the disposable local TLS certificate.")
    readFileSync(tlsCert)
  }

  const env = {
    ...process.env,
    STREAMSPACE_PLAYBACK_SMOKE_TLS_KEY: tlsKey,
    STREAMSPACE_PLAYBACK_SMOKE_TLS_CERT: tlsCert,
    STREAMSPACE_PLAYBACK_SMOKE_NAMED_HOSTS: "1",
  }
  const browserSafeEnv = { ...env }
  for (const key of [
    "STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_BASE_URL",
    "STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_ITEM_ID",
    "STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_MEDIA_SOURCE_ID",
    "STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_ACCESS_TOKEN",
    "STREAMSPACE_PLAYBACK_SMOKE_PROGRESS_API_URL",
    "STREAMSPACE_PLAYBACK_SMOKE_PROGRESS_API_TOKEN",
    "STREAMSPACE_PLAYBACK_SMOKE_PROFILE_ONE_ID",
    "STREAMSPACE_PLAYBACK_SMOKE_PROFILE_TWO_ID",
    "STREAMSPACE_AUTH_BROWSER_PASSWORD",
    "STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_ONE_EMAIL",
    "STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_ONE_PASSWORD",
    "STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_TWO_EMAIL",
    "STREAMSPACE_AUTH_BROWSER_SEERR_PROFILE_TWO_PASSWORD",
  ]) {
    delete browserSafeEnv[key]
  }
  if (rootApp) {
    chrome = run(browser, [
      "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required",
      "--ignore-certificate-errors", "--no-proxy-server", "--remote-allow-origins=*", "--remote-debugging-port=9222", `--user-data-dir=${browserProfile}`,
      "about:blank",
    ], { detached: process.platform !== "win32", env: browserSafeEnv })
    children.push(chrome)
    seerrCheckpoint("root-browser-launched")
    await waitForDevTools(9222, chrome)
    seerrCheckpoint("root-browser-ready")
    await testPrivateRootApp(9222)
  } else {
  const fixtures = run("node", ["scripts/playback-smoke-servers.mjs"], { cwd: appDir, env })
  children.push(fixtures)
  await Promise.all([
    waitForPort(3001, fixtures, "Media fixture"),
    waitForPort(3002, fixtures, "Add-on fixture"),
    waitForPort(3003, fixtures, "API fixture"),
    waitForPort(3004, fixtures, "HTTP media fixture"),
    ...(env.STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_BRIDGE === "1" ? [waitForPort(3005, fixtures, "Loopback Jellyfin test bridge")] : []),
  ])

  // Run the installed workspace CLI directly so this smoke doesn't trigger
  // pnpm's auto-install/store setup while starting an already-installed app.
  const vite = run(join(appDir, "../../node_modules/.bin/vp"), ["dev", "--host", "127.0.0.1", "--port", "3000", "--strictPort"], { cwd: appDir, env: browserSafeEnv })
  children.push(vite)
  await waitForPort(3000, vite, "Vite dev server")

  chrome = run(browser, [
    "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required",
    "--ignore-certificate-errors", "--no-proxy-server", "--remote-allow-origins=*", "--remote-debugging-port=9222", `--user-data-dir=${browserProfile}`,
    "--host-resolver-rules=MAP streamspace.test 127.0.0.1,MAP api.streamspace.test 127.0.0.1,MAP addon.streamspace.test 127.0.0.1,MAP media.streamspace.test 127.0.0.1,MAP insecure-media.streamspace.test 127.0.0.1",
    "about:blank",
  ], { detached: process.platform !== "win32", env: browserSafeEnv })
  children.push(chrome)
  await waitForDevTools(9222, chrome)
  if (env.STREAMSPACE_PLAYBACK_SMOKE_JELLYFIN_BRIDGE === "1") {
    await testJellyfinBackedSource(9222)
  } else {
    await testPlayableSource(9222)
    await testProfileScopedPlaybackResume(9222)
    await testPlayableHlsSource(9222)
    await testMixedContentGuidance(9222)
    await testPrimaryDestinations(9222)
    await testJellyfinProfileLibrary(9222)
    await testSeerrProfileRequests(9222)
    console.log("The unsupported-format message remains covered by playback-compatibility and player component tests; this smoke does not infer codec support from a URL.")
  }
  }
} catch (error) {
  if (process.env.STREAMSPACE_AUTH_BROWSER_USE_ROOT_APP === "1" && error instanceof Error) {
    const safeFailureStages = new Map([
      ["Profile One's server-side Seerr session link", "profile-one-seerr-link-confirmation"],
      ["Profile Two's server-side Seerr session link", "profile-two-seerr-link-confirmation"],
      ["the previously requested title imported into the local Radarr fixture", "imported-title-visible"],
      ["the real available status from the imported Radarr file", "imported-title-available"],
      ["Profile Two's independent empty request list", "profile-two-empty-list"],
      ["Profile Two's independent status after Profile One's import", "profile-two-import-isolation"],
      ["decoded playback from the actual root-app Library", "root-library-playback"],
    ])
    for (const [label, stage] of safeFailureStages) {
      if (error.message.includes(`Timed out waiting for ${label}.`)) {
        console.error(`SAFE ROOT BROWSER FAILURE: ${stage}`)
        break
      }
    }
    const linkState = /'s Seerr link reached safe state (invalid-credentials|not-authorized|provider-unavailable|link-failed)\./.exec(error.message)?.[1]
    if (linkState) console.error(`SAFE ROOT BROWSER FAILURE: seerr-link-${linkState}`)
  }
  console.error(
    process.env.STREAMSPACE_AUTH_BROWSER_USE_ROOT_APP === "1" && error instanceof Error
      ? error.stack ?? error.message
      : error instanceof Error ? error.message : String(error),
  )
  process.exitCode = 1
} finally {
  for (const child of children.reverse()) {
    if (child === chrome && process.platform !== "win32" && child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM")
      } catch {
        child.kill("SIGTERM")
      }
    } else {
      child.kill("SIGTERM")
    }
  }
  await Promise.all(children.map((child) => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve()
    child.once("exit", resolve)
    setTimeout(resolve, 10_000)
  })))
  rmSync(tempDir, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 })
}
