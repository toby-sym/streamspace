#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process"
import { request as httpRequest } from "node:http"
import { createServer as createHttpsServer } from "node:https"
import { execFileSync } from "node:child_process"
import { mkdtemp, mkdir, readFile, rm, writeFile, chmod } from "node:fs/promises"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import crypto from "node:crypto"

const runtime = await mkdtemp(join(tmpdir(), "streamspace-library-ui-"))
const mediaDir = join(runtime, "media")
const envFile = join(runtime, "compose.env")
const overrideFile = join(runtime, "compose.ui.override.yaml")
const project = "streamspace-library-ui-" + process.env.GITHUB_RUN_ID
const composeBase = ["compose", "--project-name", project, "--env-file", envFile, "-f", "compose.coolify.media-trial.yaml", "-f", overrideFile]
const env = {
  POSTGRES_PASSWORD: crypto.randomUUID().replaceAll("-", ""),
  BETTER_AUTH_SECRET: crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", ""),
  ADDON_ENCRYPTION_KEY: crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", ""),
  CONDUIT_URL: "https://streamspace.test:18443",
  CONDUIT_BOOTSTRAP_MODE: "first-user",
  CONDUIT_UPDATE_TRACK: "stable",
  STREAMSPACE_MEDIA_ROOT: mediaDir,
  STREAMSPACE_MEDIA_UID: "1000",
  STREAMSPACE_MEDIA_GID: "1000",
  TZ: "Etc/UTC",
  STREAMSPACE_SMOKE_EMAIL: "smoke-" + crypto.randomUUID() + "@example.test",
  STREAMSPACE_SMOKE_PASSWORD: crypto.randomUUID() + crypto.randomUUID(),
}
let proxy
let chrome
let ws
let closed = false
function compose(args, input) {
  return execFileSync("docker", [...composeBase, ...args], { encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"] })
}
async function cleanup() {
  if (closed) return
  closed = true
  try { ws?.close() } catch {}
  try { chrome?.kill("SIGTERM") } catch {}
  try { proxy?.close() } catch {}
  try { compose(["down", "--volumes", "--remove-orphans"]) } catch {}
  await rm(runtime, { recursive: true, force: true })
}
process.on("SIGINT", () => { void cleanup().finally(() => process.exit(130)) })
process.on("SIGTERM", () => { void cleanup().finally(() => process.exit(143)) })
process.on("exit", () => {
  if (closed) return
  spawnSync("docker", [...composeBase, "down", "--volumes", "--remove-orphans"], { stdio: "ignore" })
  rmSync(runtime, { recursive: true, force: true })
})
async function waitFor(label, check, attempts = 90) {
  for (let i = 0; i < attempts; i++) {
    try { if (await check()) return } catch {}
    await delay(1000)
  }
  throw new Error(label + " did not become ready")
}
async function jf(path, options = {}) {
  const bridge = 'let raw="";for await(const chunk of process.stdin)raw+=chunk;const q=JSON.parse(raw);const headers={accept:"application/json",authorization:q.token?\'MediaBrowser Token="\'+q.token+\'"\':\'MediaBrowser Client="Streamspace smoke", Device="CI", DeviceId="library-ui", Version="1"\'};if(q.body!==undefined)headers["content-type"]="application/json";const r=await fetch("http://jellyfin:8096"+q.path,{method:q.method,headers,body:q.body===undefined?undefined:JSON.stringify(q.body),signal:AbortSignal.timeout(5000)});process.stdout.write(JSON.stringify({status:r.status,text:await r.text()}))'
  const response = JSON.parse(execFileSync("docker", [...composeBase, "exec", "-T", "server", "node", "-e", bridge], {
    encoding: "utf8", input: JSON.stringify({ path, method: options.method || "GET", token: options.token, body: options.body }),
  }))
  if (response.status < 200 || response.status >= 300) throw new Error("Disposable Jellyfin request failed (" + response.status + ")")
  return response.text ? JSON.parse(response.text) : null
}
function writeEnv(values) {
  return writeFile(envFile, Object.entries(values).map(([key, value]) => key + "=" + value).join("\n") + "\n", { mode: 0o600 })
}
function runInServer(input) {
  return execFileSync("docker", [...composeBase, "exec", "-T", "server", "node", "--input-type=module", "-"], {
    encoding: "utf8", input,
    env: { ...process.env, STREAMSPACE_SMOKE_EMAIL: env.STREAMSPACE_SMOKE_EMAIL, STREAMSPACE_SMOKE_PASSWORD: env.STREAMSPACE_SMOKE_PASSWORD },
    stdio: ["pipe", "pipe", "pipe"],
  }).trim()
}
function expectStatus(actual, expected, label) {
  if (actual !== expected) throw new Error(label + " returned " + actual)
}
await mkdir(mediaDir, { recursive: true, mode: 0o755 })
await writeEnv(env)
await writeFile(overrideFile, [
  "services: {}",
  "networks:",
  "  default:",
  "    internal: true",
  "",
].join("\n"))
const generated = spawnSync("ffmpeg", [
  "-nostdin", "-hide_banner", "-loglevel", "error",
  "-f", "lavfi", "-i", "color=c=black:s=320x240:r=24:d=20",
  "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=20",
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart",
  "-shortest", join(mediaDir, "Streamspace Synthetic Library Fixture.mp4"),
], { encoding: "utf8" })
if (generated.status !== 0) throw new Error("Could not generate the disposable H.264/AAC library fixture")
await chmod(mediaDir, 0o755)
await chmod(join(mediaDir, "Streamspace Synthetic Library Fixture.mp4"), 0o644)
console.log("Starting a disposable full Compose stack with only loopback test ports.")
compose(["config", "--quiet"])
compose(["up", "-d", "--build", "--remove-orphans"])
async function healthy(service) {
  const id = compose(["ps", "-q", service]).trim()
  if (!id) return false
  return execFileSync("docker", ["inspect", "--format", "{{.State.Health.Status}}", id], { encoding: "utf8" }).trim() === "healthy"
}
await waitFor("PostgreSQL", () => healthy("postgres"))
await waitFor("Streamspace API", () => healthy("server"))
try {
  await waitFor("Jellyfin on the private Compose network", async () => {
    const info = await jf("/System/Info/Public")
    return Boolean(info?.Version)
  })
} catch (error) {
  const id = compose(["ps", "-q", "jellyfin"]).trim()
  const state = id ? execFileSync("docker", ["inspect", "--format", "state={{.State.Status}} exit={{.State.ExitCode}}", id], { encoding: "utf8" }).trim() : "container unavailable"
  const logs = compose(["logs", "--no-color", "--tail=40", "jellyfin"]).split("\n")
    .filter((line) => !line.includes("?") && !/token|password|authorization|api[_-]?key/i.test(line))
    .slice(-40).join("\n")
  console.error("Sanitized Jellyfin startup state: " + state)
  console.error("Sanitized Jellyfin startup log tail:\\n" + logs)
  throw error
}

const profileSetup = [
  'const base="http://web:8080", origin="https://streamspace.test:18443"',
  'const { randomBytes } = await import("node:crypto")',
  'const email="smoke-"+randomBytes(8).toString("hex")+"@example.test", password=randomBytes(24).toString("base64url")',
  'async function req(path,init={}){return fetch(new URL(path,base),{...init,headers:{Origin:origin,...(init.headers||{})}})}',
  'const auth=await req("/api/auth/sign-up/email",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"Disposable Owner",email,password})})',
  'if(auth.status!==200)throw new Error("Synthetic owner creation failed ("+auth.status+")")',
  'const cookie=auth.headers.getSetCookie().map((v)=>v.split(";",1)[0]).join("; ")',
  'const created=await req("/v1/households",{method:"POST",headers:{cookie,"content-type":"application/json"},body:JSON.stringify({name:"Disposable Home",profileName:"Mapped Synthetic Profile"})})',
  'if(created.status!==201)throw new Error("Synthetic profile creation failed ("+created.status+")")',
  'const first=await created.json()',
  'const other=await req("/v1/households/"+first.household.id+"/profiles",{method:"POST",headers:{cookie,"content-type":"application/json"},body:JSON.stringify({name:"Unlinked Synthetic Profile"})})',
  'if(other.status!==201)throw new Error("Second synthetic profile creation failed ("+other.status+")")',
  'const second=await other.json()',
  'console.log(JSON.stringify({householdId:first.household.id,mapped:first.profile.id,unlinked:second.profile.id,email,password}))',
].join("\n")
const profiles = JSON.parse(runInServer(profileSetup))
if (![profiles.householdId, profiles.mapped, profiles.unlinked].every((id) => typeof id === "string")) throw new Error("Streamspace profile setup failed")

const ownerPassword = crypto.randomUUID() + crypto.randomUUID()
await jf("/Startup/User", { method: "POST", body: { Name: "streamspace-test-owner", Password: ownerPassword } })
await jf("/Startup/Complete", { method: "POST", body: {} })
const owner = await jf("/Users/AuthenticateByName", { method: "POST", body: { Username: "streamspace-test-owner", Pw: ownerPassword } })
if (!owner.AccessToken || !owner.User?.Id) throw new Error("Disposable Jellyfin owner setup failed")
const query = new URLSearchParams({ name: "Streamspace synthetic library", collectionType: "movies", paths: "/media", refreshLibrary: "true" })
await jf("/Library/VirtualFolders?" + query, { method: "POST", token: owner.AccessToken, body: {} })
const folders = await jf("/Library/VirtualFolders", { token: owner.AccessToken })
const libraryId = folders.find((folder) => folder.Name === "Streamspace synthetic library")?.ItemId
if (!libraryId) throw new Error("Disposable Jellyfin library was not created")
const userPassword = crypto.randomUUID() + crypto.randomUUID()
const jfUser = await jf("/Users/New", { method: "POST", token: owner.AccessToken, body: { Name: "streamspace-mapped-profile", Password: userPassword } })
const user = await jf("/Users/" + encodeURIComponent(jfUser.Id), { token: owner.AccessToken })
await jf("/Users/" + encodeURIComponent(jfUser.Id) + "/Policy", {
  method: "POST", token: owner.AccessToken,
  body: { ...user.Policy, IsAdministrator: false, EnableAllFolders: false, EnabledFolders: [libraryId] },
})
const grant = await jf("/Users/AuthenticateByName", { method: "POST", body: { Username: "streamspace-mapped-profile", Pw: userPassword } })
if (!grant.AccessToken || !grant.User?.Id) throw new Error("Disposable Jellyfin profile auth failed")
await waitFor("synthetic Jellyfin title scan", async () => {
  const items = await jf("/Users/" + encodeURIComponent(grant.User.Id) + "/Items?ParentId=" + encodeURIComponent(libraryId) + "&IncludeItemTypes=Movie&Recursive=true", { token: grant.AccessToken })
  return items.Items?.some((item) => item.Name === "Streamspace Synthetic Library Fixture")
})
env.STREAMSPACE_JELLYFIN_URL = "http://jellyfin:8096"
env.STREAMSPACE_JELLYFIN_LIBRARY_ID = libraryId
env.STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP = "true"
env.STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON = JSON.stringify({
  [profiles.mapped]: { userId: grant.User.Id, accessToken: grant.AccessToken },
})
await writeEnv(env)
compose(["up", "-d", "--force-recreate", "server"])
await waitFor("Jellyfin-enabled Streamspace API", () => healthy("server"))

const keyPath = join(runtime, "tls.key"), certPath = join(runtime, "tls.crt")
const cert = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "1", "-subj", "/CN=streamspace.test", "-addext", "subjectAltName=DNS:streamspace.test"], { stdio: "ignore" })
if (cert.status !== 0) throw new Error("Could not create disposable local TLS certificate")
const webContainer = compose(["ps", "-q", "web"]).trim()
const webAddress = execFileSync("docker", ["inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", webContainer], { encoding: "utf8" }).trim()
if (!webAddress) throw new Error("The Compose web service has no private network address")
proxy = createHttpsServer({ key: await readFile(keyPath), cert: await readFile(certPath) }, (request, response) => {
  const upstream = httpRequest({ hostname: webAddress, port: 8080, path: request.url, method: request.method, headers: { ...request.headers, host: "streamspace.test:18443", "x-forwarded-proto": "https" } }, (res) => {
    response.writeHead(res.statusCode || 502, res.headers)
    res.pipe(response)
  })
  upstream.on("error", () => { response.writeHead(502); response.end() })
  request.pipe(upstream)
}).listen(18443, "127.0.0.1")
const browserPath = ["google-chrome", "chromium", "chromium-browser"].map((name) => spawnSync("which", [name], { encoding: "utf8" })).find((result) => result.status === 0)?.stdout.trim()
if (!browserPath) throw new Error("Hosted runner has no Chromium binary")
chrome = spawn(browserPath, ["--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--ignore-certificate-errors", "--no-proxy-server", "--remote-debugging-port=9222", "--user-data-dir=" + join(runtime, "chrome-profile"), "--host-resolver-rules=MAP streamspace.test 127.0.0.1,MAP * ~NOTFOUND", "about:blank"], { stdio: "ignore" })
await waitFor("Chromium DevTools", async () => (await fetch("http://127.0.0.1:9222/json/version").catch(() => undefined))?.ok)
const targetResponse = await fetch("http://127.0.0.1:9222/json/new?" + encodeURIComponent("https://streamspace.test:18443/"), { method: "PUT" })
const target = await targetResponse.json()
ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }) })
let nextId = 0
const pending = new Map(), browserRequests = [], browserLogs = []
ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    const item = pending.get(message.id); pending.delete(message.id)
    if (message.error) item.reject(new Error("Chromium command failed: " + item.method))
    else item.resolve(message.result)
  } else if (message.method === "Network.requestWillBeSent") browserRequests.push(message.params.request.url)
  else if (message.method === "Runtime.consoleAPICalled" || message.method === "Runtime.exceptionThrown") browserLogs.push(JSON.stringify(message.params))
})
function cdp(method, params = {}) {
  const id = ++nextId
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject, method }); ws.send(JSON.stringify({ id, method, params })) })
}
async function evaluate(expression) {
  const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error("Browser assertion failed")
  return result.result?.value
}
async function waitForText(text, attempts = 100) {
  for (let i = 0; i < attempts; i++) {
    if (await evaluate("document.body?.innerText?.includes(" + JSON.stringify(text) + ") ?? false")) return
    await delay(200)
  }
  throw new Error("Expected app state not rendered: " + text)
}
await cdp("Network.enable")
await cdp("Runtime.enable")
await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
await cdp("Page.enable")
await cdp("Page.navigate", { url: "https://streamspace.test:18443/" })
await waitForText("Sign in")
const login = await evaluate('fetch("/api/auth/sign-in/email",{method:"POST",credentials:"include",headers:{"content-type":"application/json"},body:JSON.stringify({email:' + JSON.stringify(profiles.email) + ',password:' + JSON.stringify(profiles.password) + '})}).then(async r=>({status:r.status}))')
expectStatus(login.status, 200, "Actual browser login to disposable Compose app")
await cdp("Page.reload")
await waitForText("Library")
await evaluate('document.querySelector(\'button[data-section="library"]\')?.click()')
await waitForText("Streamspace Synthetic Library Fixture")
await waitForText("Browse only · playback not connected")
if (await evaluate('Array.from(document.querySelectorAll("button,a")).some(e=>/^(play|watch now)$/i.test(e.textContent.trim()))')) throw new Error("Jellyfin Library exposed a play action")
if (!(await evaluate('(()=>{const b=document.querySelector(\'button[aria-label^="Switch profile"]\');if(!b)return false;b.click();const o=Array.from(document.querySelectorAll(\'[role="option"]\')).find(x=>x.textContent.includes("Unlinked Synthetic Profile"));if(!o)return false;o.click();return true})()'))) throw new Error("Could not select the unmapped profile")
await waitForText("This Streamspace profile is not linked to a Jellyfin user.")
if (await evaluate('document.body.innerText.includes("Streamspace Synthetic Library Fixture")')) throw new Error("Prior profile title remained visible after switching")
if (!(await evaluate('(()=>{const b=document.querySelector(\'button[aria-label^="Switch profile"]\');if(!b)return false;b.click();const o=Array.from(document.querySelectorAll(\'[role="option"]\')).find(x=>x.textContent.includes("Mapped Synthetic Profile"));if(!o)return false;o.click();return true})()'))) throw new Error("Could not restore mapped profile")
await waitForText("Streamspace Synthetic Library Fixture")
await evaluate('document.querySelector(\'button[data-section="library"]\')?.click()')
await waitForText("Streamspace Synthetic Library Fixture")
compose(["stop", "jellyfin"])
await waitForText("The configured Jellyfin library is unavailable.")
await evaluate('document.querySelector(\'button[data-section="discover"]\')?.click()')
await waitForText("Streaming")
const requestLeak = browserRequests.some((url) => url.includes(grant.AccessToken) || url.includes(grant.User.Id) || url.includes("jellyfin:8096") || url.includes("/Videos/") || url.includes("PlaybackInfo") || url.includes("api_key="))
if (requestLeak) throw new Error("Browser request exposed Jellyfin credentials, identity, or media URL")
const logText = browserLogs.join("\n")
if (logText.includes(grant.AccessToken) || logText.includes(grant.User.Id)) throw new Error("Browser console exposed Jellyfin credentials or identity")
console.log("PASS: full Compose login and 390px Library showed the generated title only for its mapped profile.")
console.log("PASS: unmapped profile received a safe unlinked state; Jellyfin outage showed a safe error; Streaming navigation still rendered.")
console.log("PASS: browser had no Jellyfin token, upstream user ID, or media URL; playback remained unavailable.")
await cleanup()
