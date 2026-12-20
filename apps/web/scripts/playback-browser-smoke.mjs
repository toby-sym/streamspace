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
const origin = "https://streamspace.test:3000"
const apiOrigin = "https://api.streamspace.test:3003"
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

  constructor(socket) {
    this.socket = socket
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data)
      if (message.method === "Network.requestWillBeSent") {
        this.requestUrls.push(message.params.request.url)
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
    throw new Error(`Timed out waiting for ${label}.`)
  }

  async close() {
    try {
      await this.send("Page.close")
    } catch {
      // Chrome may close the target before its command response reaches DevTools.
    }
    this.socket.close()
  }
}

async function openPage(devToolsPort, viewport) {
  const initialUrl = viewport ? "about:blank" : `${origin}/playback-smoke.html?tls=1`
  const response = await fetch(
    `http://127.0.0.1:${devToolsPort}/json/new?${encodeURIComponent(initialUrl)}`,
    { method: "PUT" },
  )
  if (!response.ok) throw new Error("Chrome could not create a playback smoke tab.")
  const target = await response.json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true })
    socket.addEventListener("error", () => reject(new Error("Chrome DevTools connection failed.")), { once: true })
  })
  const page = new DevToolsPage(socket)
  await page.send("Page.enable")
  await page.send("Network.enable")
  await page.send("Runtime.enable")
  if (viewport) {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: viewport.mobile,
    })
    await page.send("Page.navigate", { url: `${origin}/playback-smoke.html?tls=1` })
  }
  await page.waitFor("document.readyState === 'complete'", "the Streamspace smoke page")
  await page.waitFor("Boolean(document.querySelector('input[aria-label=\"Search or paste a link\"]'))", "the Streamspace search field")
  return page
}

async function resetProgressFixture(page) {
  const status = await page.evaluate(
    `fetch(${JSON.stringify(`${apiOrigin}/__smoke/reset-progress`)}, { method: 'POST', credentials: 'include' }).then((response) => response.status)`,
  )
  if (status !== 200) throw new Error("The synthetic progress fixture could not be reset between browser checks.")
}

async function searchForFixture(page, waitForSourcePicker = true) {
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
  if (waitForSourcePicker) {
    await page.waitFor("Boolean(document.querySelector('[data-source-provider]'))", "the add-on source list")
  }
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
    await resetProgressFixture(page)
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

async function testPlayableHlsSource(port) {
  const page = await openPage(port)
  try {
    await resetProgressFixture(page)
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
  const page = await openPage(port, { width: 390, height: 844, mobile: true })
  try {
    await resetProgressFixture(page)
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
    await page.evaluate(`(() => {
      const chooseAnother = [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Choose another source')
      if (!chooseAnother) throw new Error('The failed-source recovery action was not visible.')
      chooseAnother.click()
    })()`)
    await page.waitFor("Boolean(document.querySelector('[data-source-provider]'))", "the source picker after a failed source")
    const returnedToSources = await page.evaluate(`(() => ({
      hasPlayer: Boolean(document.querySelector('video')),
      hasEpisode: document.body.textContent?.includes('Thirty Second Playback and Seek Check') ?? false,
      hasMp4: [...document.querySelectorAll('button')].some((button) => button.getAttribute('aria-label') === 'Play Generated H.264/AAC HTTPS fixture'),
      hasHls: [...document.querySelectorAll('button')].some((button) => button.getAttribute('aria-label') === 'Play Generated H.264/AAC HLS HTTPS fixture'),
      viewport: window.innerWidth,
    }))()`)
    if (returnedToSources.hasPlayer || !returnedToSources.hasEpisode || !returnedToSources.hasMp4 || !returnedToSources.hasHls || returnedToSources.viewport !== 390) {
      throw new Error(`Phone recovery did not return to the same idle source list (${JSON.stringify(returnedToSources)}).`)
    }
    await selectSource(page, "Generated H.264/AAC HTTPS fixture")
    await page.waitFor(
      `(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && !video.paused && video.videoWidth > 0 })()`,
      "explicit selection of a compatible HTTPS fixture after recovery",
      30_000,
    )
    const recoveredOrigin = await page.evaluate("new URL(document.querySelector('video').currentSrc).origin")
    if (recoveredOrigin !== "https://media.streamspace.test:3001") {
      throw new Error("The explicitly selected recovery source was not requested directly from the fixture origin.")
    }
    console.log("PASS Chromium phone recovery: mixed-content error returns to the same idle source picker; a user-selected HTTPS H.264/AAC fixture plays directly.")
  } finally {
    await page.close()
  }
}

async function testProgressContinuity(port) {
  const page = await openPage(port)
  const firstProfile = "local-playback-smoke-profile"
  const secondProfile = "local-playback-smoke-profile-two"
  const videoId = "local-playback-smoke-episode"
  const progressUrl = `${apiOrigin}/v1/profiles/${firstProfile}/progress/${videoId}`
  try {
    await resetProgressFixture(page)
    await searchForFixture(page)
    await selectSource(page, "Generated H.264/AAC HTTPS fixture")
    await page.waitFor(
      `(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && !video.paused && video.videoWidth > 0 })()`,
      "playback before saving fixture progress",
      30_000,
    )
    await page.evaluate(`(() => {
      const seek = document.querySelector('input[aria-label="Seek"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(seek, '12')
      seek.dispatchEvent(new Event('input', { bubbles: true }))
      seek.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await page.waitFor("document.querySelector('video').currentTime >= 11.5", "the progress test seek", 10_000)
    await page.evaluate(`[...document.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'Pause')?.click()`)
    await page.waitFor("document.querySelector('video')?.paused", "the player pause before saving progress")

    const appProgressReadWasSent = page.requestUrls.some((url) => url === progressUrl)
    const savedPosition = await page.waitFor(
      `fetch(${JSON.stringify(progressUrl)}, { credentials: 'include' }).then((response) => response.json()).then(({ item }) => item && item.positionMs >= 11_500 ? item.positionMs : false)`,
      "the authenticated profile progress write",
      15_000,
    )
    if (savedPosition < 11_500 || savedPosition > 30_000) {
      throw new Error(`The saved progress position was outside the expected fixture range (${savedPosition} ms).`)
    }
    const progressWriteWasSent = page.requestUrls.some(
      (url) => new URL(url).pathname === `/v1/profiles/${firstProfile}/progress/operations`,
    )
    if (!appProgressReadWasSent || !progressWriteWasSent) {
      throw new Error("Progress did not use the app's profile-scoped API read and write paths.")
    }

    await page.evaluate(`document.querySelector('button[aria-label="Back to details"]')?.click()`)
    await page.waitFor("!document.querySelector('video')", "return from playback to title details")
    await page.evaluate(`document.querySelector('button[aria-label="Back"]')?.click()`)
    await page.waitFor(`!document.querySelector('[role="dialog"][aria-label$=" details"]')`, "return to Home")
    await page.evaluate(`(() => {
      document.querySelector('[data-section="home"]')?.click()
      const input = document.querySelector('input[aria-label="Search or paste a link"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await page.evaluate("new Promise((resolve) => setTimeout(resolve, 400))")
    await page.send("Page.reload")
    await page.waitFor("document.readyState === 'complete'", "the reloaded signed-in fixture")
    await page.waitFor("Boolean(document.querySelector('input[aria-label=\"Search or paste a link\"]'))", "the search field after reload")
    const progressAfterReload = await page.evaluate(
      `fetch(${JSON.stringify(`${apiOrigin}/v1/profiles/${firstProfile}/progress?view=continue&limit=50&offset=0`)}, { credentials: 'include' }).then((response) => response.json()).then(({ items }) => items.map(({ videoId, positionMs, watched, playbackSource }) => ({ videoId, positionMs, watched, hasSavedSource: Boolean(playbackSource), expectedProvider: playbackSource?.addonId === 'streamspace.local.playback-smoke', expectedSource: playbackSource?.sourceKey === 'url:https://media.streamspace.test:3001/fixture.mp4' })))`,
    )
    if (!progressAfterReload.some((item) => item.videoId === videoId && !item.watched && item.hasSavedSource && item.expectedProvider && item.expectedSource)) {
      throw new Error(`The progress fixture did not retain an unfinished sourced episode after reload (${JSON.stringify(progressAfterReload)}).`)
    }
    await page.waitFor(
      `Boolean(document.querySelector('button[aria-label="Resume Local Playback Smoke Series"]'))`,
      "the persisted Continue Watching entry for Fixture Profile",
      15_000,
    )
    await page.evaluate(
      `localStorage.setItem('conduit.device-preferences.v1', JSON.stringify({ autoSelectSavedStreams: true }))`,
    )
    await page.evaluate(`document.querySelector('button[aria-label="Resume Local Playback Smoke Series"]')?.click()`)
    const resumeOutcome = await page.waitFor(
      `(() => {
        const video = document.querySelector('video')
        if (video && video.readyState >= 2 && !video.paused && video.currentTime >= ${(savedPosition / 1000) - 1} && video.videoWidth > 0) {
          return { kind: 'playing', position: video.currentTime, sourceOrigin: new URL(video.currentSrc).origin }
        }
        const recoveryMessage = document.querySelector('[role="alert"]')?.textContent?.trim()
        if (recoveryMessage) {
          return { kind: 'picker', error: recoveryMessage }
        }
        return false
      })()`,
      "same-profile Continue Watching resume from the persisted position",
      30_000,
    )
    if (resumeOutcome.kind !== "playing") {
      throw new Error(`Continue Watching did not start the saved source (${JSON.stringify(resumeOutcome)}).`)
    }
    const resumed = await page.evaluate(`(() => ({
      profile: document.querySelector('button[aria-label^="Switch profile, current profile"]')?.getAttribute('aria-label'),
      sourceOrigin: new URL(document.querySelector('video').currentSrc).origin,
      position: document.querySelector('video').currentTime,
    }))()`)
    if (!resumed.profile?.includes("Fixture Profile") || resumed.sourceOrigin !== "https://media.streamspace.test:3001") {
      throw new Error(`Progress resumed under the wrong profile or source (${JSON.stringify(resumed)}).`)
    }

    await page.evaluate(`document.querySelector('button[aria-label="Back to details"]')?.click()`)
    await page.waitFor("!document.querySelector('video')", "return from resumed playback")
    await page.evaluate(`document.querySelector('button[aria-label="Back"]')?.click()`)
    await page.waitFor(`!document.querySelector('[role="dialog"][aria-label$=" details"]')`, "return Home before changing profiles")
    await page.evaluate(`document.querySelector('button[aria-label="Switch profile, current profile Fixture Profile"]')?.click()`)
    await page.waitFor(`Boolean(document.querySelector('[role="listbox"]'))`, "the profile picker")
    await page.evaluate(`[...document.querySelectorAll('[role="option"]')].find((option) => option.textContent?.includes('Second Fixture Profile'))?.click()`)
    await page.waitFor(
      `document.querySelector('button[aria-label^="Switch profile, current profile"]')?.getAttribute('aria-label') === 'Switch profile, current profile Second Fixture Profile'`,
      "switching to the second synthetic profile",
    )
    const secondProfileResumeVisible = await page.evaluate(
      `Boolean(document.querySelector('button[aria-label="Resume Local Playback Smoke Series"]'))`,
    )
    if (secondProfileResumeVisible) {
      throw new Error("The first profile's Continue Watching entry appeared in the second profile.")
    }
    await searchForFixture(page)
    const secondProfileItem = await page.evaluate(`fetch(${JSON.stringify(`${apiOrigin}/v1/profiles/${secondProfile}/progress/${videoId}`)}, { credentials: 'include' }).then((response) => response.json()).then(({ item }) => item)`)
    if (secondProfileItem !== null || await page.evaluate("Boolean(document.querySelector('video'))")) {
      throw new Error("The second profile saw or automatically played the first profile's saved progress.")
    }
    console.log(`PASS Chromium progress continuity: authenticated UI saved ${Math.round(savedPosition)} ms for Fixture Profile, reloaded and resumed from Continue Watching on the same HTTPS source, and kept Second Fixture Profile empty without autoplay.`)
  } finally {
    await page.close()
  }
}

let chrome
try {
  requireCommand("openssl", ["version"])
  requireCommand("ffmpeg", ["-version"])
  const browser = findBrowser()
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

  const env = {
    ...process.env,
    STREAMSPACE_PLAYBACK_SMOKE_TLS_KEY: tlsKey,
    STREAMSPACE_PLAYBACK_SMOKE_TLS_CERT: tlsCert,
    STREAMSPACE_PLAYBACK_SMOKE_NAMED_HOSTS: "1",
  }
  const fixtures = run("node", ["scripts/playback-smoke-servers.mjs"], { cwd: appDir, env })
  children.push(fixtures)
  await Promise.all([waitForPort(3001, fixtures, "Media fixture"), waitForPort(3002, fixtures, "Add-on fixture"), waitForPort(3003, fixtures, "API fixture"), waitForPort(3004, fixtures, "HTTP media fixture")])

  const vite = run("pnpm", ["run", "dev", "--host", "127.0.0.1", "--port", "3000", "--strictPort"], { cwd: appDir, env })
  children.push(vite)
  await waitForPort(3000, vite, "Vite dev server")

  chrome = run(browser, [
    "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required",
    "--ignore-certificate-errors", "--no-proxy-server", "--remote-allow-origins=*", "--remote-debugging-port=9222", `--user-data-dir=${browserProfile}`,
    "--host-resolver-rules=MAP streamspace.test 127.0.0.1,MAP api.streamspace.test 127.0.0.1,MAP addon.streamspace.test 127.0.0.1,MAP media.streamspace.test 127.0.0.1,MAP insecure-media.streamspace.test 127.0.0.1",
    "about:blank",
  ], { detached: process.platform !== "win32" })
  children.push(chrome)
  await waitForDevTools(9222, chrome)
  await testPlayableSource(9222)
  await testPlayableHlsSource(9222)
  await testMixedContentGuidance(9222)
  await testProgressContinuity(9222)
  console.log("The unsupported-format message remains covered by playback-compatibility and player component tests; this smoke does not infer codec support from a URL.")
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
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
