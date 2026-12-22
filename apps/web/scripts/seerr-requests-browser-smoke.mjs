import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { request as httpsRequest } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = new URL("../../../", import.meta.url).pathname
const temp = mkdtempSync(join(tmpdir(), "streamspace-seerr-browser-"))
const chromeData = join(temp, "chrome")
const chromePortFile = join(chromeData, "DevToolsActivePort")
const tlsKey = join(temp, "seerr-browser.key")
const tlsCert = join(temp, "seerr-browser.crt")
const host = "127.0.0.1"
const webPort = 4173
const cert = spawnSync("openssl", [
  "req", "-x509", "-newkey", "rsa:2048", "-nodes",
  "-keyout", tlsKey, "-out", tlsCert, "-days", "1",
  "-subj", "/CN=127.0.0.1",
  "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
], { stdio: "ignore" })
if (cert.status !== 0) {
  rmSync(temp, { recursive: true, force: true })
  throw new Error("Could not create the disposable browser TLS certificate")
}
const children = []
const apiOrigin = process.env.STREAMSPACE_SEERR_BROWSER_API_URL
const email = process.env.STREAMSPACE_SEERR_BROWSER_EMAIL
const password = process.env.STREAMSPACE_SEERR_BROWSER_PASSWORD
const profiles = {
  mapped: process.env.STREAMSPACE_SEERR_BROWSER_PROFILE_MAPPED,
  unlinked: process.env.STREAMSPACE_SEERR_BROWSER_PROFILE_UNLINKED,
  expired: process.env.STREAMSPACE_SEERR_BROWSER_PROFILE_EXPIRED,
}
if (!apiOrigin || !email || !password || Object.values(profiles).some((value) => !value)) {
  throw new Error("Missing disposable browser smoke configuration")
}

function browserPath() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN
  for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    const found = spawnSync("which", [name], { encoding: "utf8" })
    if (found.status === 0) return found.stdout.trim()
  }
  throw new Error("A Chromium browser is required for the Seerr browser smoke")
}

function launch(command, args, options = {}) {
  const child = spawn(command, args, { stdio: "ignore", ...options })
  children.push(child)
  return child
}

async function waitForHttp(url, child, label) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${label} process exited with code ${child.exitCode}`)
    try {
      const status = await new Promise((resolve, reject) => {
        const request = httpsRequest(url, { rejectUnauthorized: false }, (response) => {
          response.resume()
          response.on("end", () => resolve(response.statusCode ?? 0))
        })
        request.on("error", reject)
        request.end()
      })
      if (status === 200) return
      if (status !== 404) throw new Error(`${label} returned HTTP ${status}`)
    } catch (cause) {
      if (cause instanceof Error && cause.message.includes("returned HTTP")) throw cause
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`${label} timed out waiting for HTTP readiness`)
}

const vite = spawn("pnpm", ["--filter", "@conduit/web", "exec", "vite", "--host", host, "--port", String(webPort), "--strictPort"], {
  cwd: root,
  env: {
    ...process.env,
    STREAMSPACE_SEERR_BROWSER_SMOKE: "1",
    STREAMSPACE_SEERR_BROWSER_API_URL: apiOrigin,
    STREAMSPACE_PLAYBACK_SMOKE_TLS_KEY: tlsKey,
    STREAMSPACE_PLAYBACK_SMOKE_TLS_CERT: tlsCert,
  },
  stdio: ["ignore", "pipe", "pipe"],
})
children.push(vite)
let viteOutput = ""
for (const stream of [vite.stdout, vite.stderr]) {
  stream.on("data", (chunk) => { viteOutput = (viteOutput + String(chunk)).slice(-4000) })
}
let chrome
let socket
let phase = "starting the local UI fixture"
try {
  await waitForHttp(`https://${host}:${webPort}/seerr-requests-smoke.html`, vite, "Seerr Requests UI fixture")
  phase = "starting Chromium"
  chrome = launch(browserPath(), [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--ignore-certificate-errors",
    "--remote-debugging-port=0",
    `--user-data-dir=${chromeData}`,
    "about:blank",
  ])
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    try { readFileSync(chromePortFile, "utf8"); break } catch {}
    if (chrome.exitCode !== null) throw new Error("Chromium exited before DevTools started")
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const [port, browserPathValue] = readFileSync(chromePortFile, "utf8").trim().split("\n")
  if (!port || !browserPathValue) throw new Error("Chromium DevTools did not start")
  const targetResponse = await fetch(`http://${host}:${port}/json/new?${encodeURIComponent("about:blank")}`, { method: "PUT" })
  if (!targetResponse.ok) throw new Error("Could not open the disposable browser tab")
  const target = await targetResponse.json()
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true })
    socket.addEventListener("error", () => reject(new Error("Could not connect to Chromium DevTools")), { once: true })
  })
  let nextId = 0
  const pending = new Map()
  const requests = []
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data)
    if (message.method === "Network.requestWillBeSent") {
      requests.push({ method: message.params.request.method, url: message.params.request.url, headers: message.params.request.headers })
    }
    if (message.id === undefined) return
    const item = pending.get(message.id)
    if (!item) return
    pending.delete(message.id)
    if (message.error) item.reject(new Error(message.error.message))
    else item.resolve(message.result)
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result?.value
  }
  const waitFor = async (expression, label) => {
    const until = Date.now() + 20_000
    while (Date.now() < until) {
      if (await evaluate(expression)) return
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    throw new Error(`Timed out waiting for ${label}`)
  }
  await send("Page.enable")
  await send("Network.enable")
  await send("Runtime.enable")

  async function visit(profile, name) {
    const start = requests.length
    const url = `https://${host}:${webPort}/seerr-requests-smoke.html?profile=${encodeURIComponent(profile)}&name=${encodeURIComponent(name)}`
    await send("Page.navigate", { url })
    await waitFor("document.readyState === 'complete' && Boolean(document.querySelector('input[type=email]'))", "the disposable sign-in screen")
    await evaluate(`(() => {
      const emailInput = document.querySelector('input[aria-label="Email"]')
      const passwordInput = document.querySelector('input[aria-label="Password"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
      setter.call(emailInput, ${JSON.stringify(email)})
      emailInput.dispatchEvent(new Event("input", { bubbles: true }))
      setter.call(passwordInput, ${JSON.stringify(password)})
      passwordInput.dispatchEvent(new Event("input", { bubbles: true }))
      document.querySelector("form").requestSubmit()
    })()`)
    await waitFor("document.querySelector('h1')?.textContent === 'Add to Library'", "the signed-in Add to Library screen")
    return start
  }

  phase = "checking a mapped profile in the real browser"
  let start = await visit(profiles.mapped, "Mapped Fixture")
  await waitFor("document.body.innerText.includes('Ready to read this profile')", "real Seerr readiness in the UI")
  await waitFor("document.body.innerText.includes('This Seerr account has no requests yet.')", "the real Seerr empty own-request state")
  if (await evaluate("document.body.innerText.includes('Could not play this stream')")) throw new Error("Unexpected player UI in the Requests view")
  const realRequests = requests.slice(start).filter((request) => new URL(request.url).pathname.includes("/v1/profiles/"))
  if (!realRequests.some((request) => request.url.endsWith("/seerr/connection")) || !realRequests.some((request) => request.url.endsWith("/seerr/requests"))) {
    throw new Error("The browser did not load connection readiness and own request status")
  }
  if (realRequests.some((request) => request.method !== "GET")) {
    throw new Error("The browser made an unexpected non-read request")
  }
  if (realRequests.some((request) => {
    const cookie = String(request.headers.Cookie ?? request.headers.cookie ?? "")
    return !/better-auth\.session_token=/i.test(cookie) || /seerr|jellyfin/i.test(cookie)
  })) {
    throw new Error("A provider cookie or identity appeared in browser request headers")
  }
  phase = "checking unlinked-profile guidance"
  start = await visit(profiles.unlinked, "Unlinked Fixture")
  await waitFor("document.body.innerText.includes('is not linked to a Seerr account')", "unlinked-profile setup guidance")
  if (requests.slice(start).some((request) => new URL(request.url).pathname.endsWith("/seerr/requests"))) {
    throw new Error("An unlinked profile requested upstream status")
  }

  phase = "checking expired-profile unlink recovery"
  start = await visit(profiles.expired, "Expired Fixture")
  await waitFor("document.body.innerText.includes('linked Seerr session expired')", "expired-profile guidance")
  const unlinkSelector = "button"
  const clicked = await evaluate(`(() => [...document.querySelectorAll(${JSON.stringify(unlinkSelector)})].find((button) => button.textContent?.includes('Unlink Expired Fixture'))?.click())()`)
  void clicked
  await waitFor("document.body.innerText.includes('Expired Fixture is not linked to a Seerr account')", "unlink to clear expired readiness")
  if (requests.slice(start).some((request) => request.method === "POST" && new URL(request.url).pathname.startsWith("/v1/"))) {
    throw new Error("The browser submitted a content request while checking profile status")
  }
  console.log("PASS real Chromium Add to Library UI: persisted mapped session showed real Seerr readiness and its own empty list; unlinked profile received setup guidance; expired profile was explicitly unlinked and readiness cleared. Browser signed in through disposable Better Auth; Seerr credentials stayed server-side; no content request was submitted.")
} catch (cause) {
  const detail = cause instanceof Error ? cause.message : "unexpected browser error"
  const safeViteLines = viteOutput.split(/\\r?\\n/).filter((line) => /error|failed|cannot|EADDR|ENOENT|not found/i.test(line)).slice(-3).join(" ").slice(0, 500)
  const suffix = safeViteLines ? `; Vite: ${safeViteLines}` : ""
  console.error(`Seerr browser smoke failed during ${phase}: ${detail}${suffix}`)
  throw new Error("Seerr browser smoke failed")
} finally {
  socket?.close()
  for (const child of children.reverse()) if (child.exitCode === null) child.kill("SIGTERM")
  await Promise.all(children.map((child) => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(undefined)
    child.once("exit", resolve)
    setTimeout(resolve, 2_000).unref()
  })))
  rmSync(temp, { recursive: true, force: true })
}
