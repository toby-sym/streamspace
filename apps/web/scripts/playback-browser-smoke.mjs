import { spawn, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import net from "node:net"

const appDir = new URL("../", import.meta.url).pathname
const tempDir = mkdtempSync(join(tmpdir(), "streamspace-browser-playback-"))
const tlsKey = join(tempDir, "local.key")
const tlsCert = join(tempDir, "local.crt")
const browserProfile = join(tempDir, "browser")
const origin = "https://streamspace.test:3000"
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

async function captureResponsivePlayerFixtures(port) {
  const captureDir = process.env.STREAMSPACE_PLAYER_CAPTURE_DIR
  if (!captureDir) return
  mkdirSync(captureDir, { recursive: true })

  const viewports = [
    { name: "phone-portrait-390x844", width: 390, height: 844, mobile: true, minimumTarget: 44 },
    { name: "phone-landscape-844x390", width: 844, height: 390, mobile: true, minimumTarget: 44 },
    { name: "desktop-1280x800", width: 1280, height: 800, mobile: false, minimumTarget: 40 },
  ]

  for (const viewport of viewports) {
    const page = await openPage(port, viewport)
    try {
      await searchForFixture(page)
      const sourceState = await page.evaluate(`(() => {
        const filter = document.querySelector('[data-source-filter] button')
        const play = [...document.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'Play Generated H.264/AAC HTTPS fixture')
        if (!filter || !play) throw new Error('Expected source filter and synthetic Play action were not rendered.')
        filter.focus()
        const rect = (element) => { const box = element.getBoundingClientRect(); return { width: box.width, height: box.height, left: box.left, right: box.right } }
        return { viewport: window.innerWidth, documentWidth: document.documentElement.scrollWidth, filter: rect(filter), play: rect(play), focusedFilter: document.activeElement === filter }
      })()`)
      if (sourceState.viewport !== viewport.width || sourceState.documentWidth > viewport.width + 1) {
        throw new Error(`${viewport.name}: source picker overflows the viewport (${JSON.stringify(sourceState)}).`)
      }
      if (!sourceState.focusedFilter || sourceState.filter.width < viewport.minimumTarget || sourceState.filter.height < viewport.minimumTarget) {
        throw new Error(`${viewport.name}: add-on filter is not focused or misses the touch target (${JSON.stringify(sourceState)}).`)
      }
      if (sourceState.play.width < viewport.minimumTarget || sourceState.play.height < viewport.minimumTarget || sourceState.play.left < 0 || sourceState.play.right > viewport.width + 1) {
        throw new Error(`${viewport.name}: source Play action is cramped or clipped (${JSON.stringify(sourceState)}).`)
      }
      const sourceShot = await page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false })
      writeFileSync(join(captureDir, `${viewport.name}-source-picker.png`), Buffer.from(sourceShot.data, "base64"))

      await selectSource(page, "Generated H.264/AAC HTTPS fixture")
      await page.waitFor(
        `(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && !video.paused && video.videoWidth > 0 })()`,
        `${viewport.name} synthetic browser playback`,
        30_000,
      )
      const playerState = await page.evaluate(`(() => {
        const audio = document.querySelector('button[aria-label^="Audio"]')
        const vlc = document.querySelector('a[aria-label="Open selected stream in VLC"]')
        const row = [...document.querySelectorAll('.web-player-controls')].find((element) => element.className.includes('absolute'))?.querySelector('div.flex.min-w-0.items-center')
        if (!audio || !vlc || !row) throw new Error('Expected Audio, VLC and player-control row were not rendered.')
        audio.focus()
        const rect = (element) => { const box = element.getBoundingClientRect(); return { width: box.width, height: box.height, left: box.left, right: box.right } }
        return { audio: rect(audio), vlc: rect(vlc), rowScrollWidth: row.scrollWidth, rowClientWidth: row.clientWidth, focusedAudio: document.activeElement === audio }
      })()`)
      if (!playerState.focusedAudio || playerState.audio.width < viewport.minimumTarget || playerState.audio.height < viewport.minimumTarget || playerState.vlc.width < viewport.minimumTarget || playerState.vlc.height < viewport.minimumTarget) {
        throw new Error(`${viewport.name}: Audio/VLC focus or target size failed (${JSON.stringify(playerState)}).`)
      }
      if (playerState.rowScrollWidth > playerState.rowClientWidth + 1) {
        throw new Error(`${viewport.name}: player controls overflow horizontally (${JSON.stringify(playerState)}).`)
      }
      const playerShot = await page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false })
      writeFileSync(join(captureDir, `${viewport.name}-player.png`), Buffer.from(playerShot.data, "base64"))
      console.log(`PASS ${viewport.name}: source filter ${sourceState.filter.width}×${sourceState.filter.height}px; source action ${sourceState.play.width}×${sourceState.play.height}px; Audio/VLC ${playerState.audio.width}×${playerState.audio.height}/${playerState.vlc.width}×${playerState.vlc.height}px; player row ${playerState.rowClientWidth}px without overflow.`)
    } finally {
      await page.close()
    }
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

async function testPlayableHlsSource(port) {
  const page = await openPage(port)
  try {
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
  await captureResponsivePlayerFixtures(9222)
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
