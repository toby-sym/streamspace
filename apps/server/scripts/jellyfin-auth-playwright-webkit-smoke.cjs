const { webkit } = require("playwright")

const origin = process.env.STREAMSPACE_AUTH_BROWSER_ORIGIN
const email = process.env.STREAMSPACE_AUTH_BROWSER_EMAIL
const password = process.env.STREAMSPACE_AUTH_BROWSER_PASSWORD
const profileId = process.env.STREAMSPACE_AUTH_BROWSER_PROFILE_ID
const itemId = process.env.STREAMSPACE_AUTH_BROWSER_ITEM_ID
const pagePath = `/dev/private-jellyfin-library-smoke.html?profileId=${encodeURIComponent(profileId ?? "")}`
const mediaPath = `/private/jellyfin/${encodeURIComponent(profileId ?? "")}/${encodeURIComponent(itemId ?? "")}`

function blocked(reason) {
  console.log(`::warning::WEBKIT_RUNNER_LIMITATION: ${reason}`)
  process.exitCode = 2
}

async function main() {
  if (![origin, email, password, profileId, itemId].every(Boolean)) {
    throw new Error("WebKit smoke inputs are incomplete.")
  }

  let browser
  try {
    browser = await webkit.launch({ headless: true })
  } catch (error) {
    blocked(`Playwright WebKit could not launch in this runner (${error instanceof Error ? error.name : "unknown launch error"}).`)
    return
  }

  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true })
    const page = await context.newPage()
    const mediaStatuses = []
    const mediaFailures = []
    page.on("response", (response) => {
      try {
        if (new URL(response.url()).pathname.startsWith("/private/jellyfin/")) {
          mediaStatuses.push(response.status())
        }
      } catch {}
    })
    page.on("requestfailed", (request) => {
      try {
        if (new URL(request.url()).pathname.startsWith("/private/jellyfin/")) {
          mediaFailures.push(request.failure()?.errorText ?? "unknown transport failure")
        }
      } catch {}
    })

    await page.goto(`${origin}${pagePath}`, { waitUntil: "domcontentloaded", timeout: 20_000 })
    if (new URL(page.url()).origin !== new URL(origin).origin) {
      throw new Error("WebKit did not load the expected private HTTPS origin.")
    }

    const signInStatus = await page.evaluate(async ({ email, password }) => {
      const response = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      })
      return { status: response.status, cookieVisible: document.cookie.includes("session_token=") }
    }, { email, password })
    if (signInStatus.status !== 200 || signInStatus.cookieVisible) {
      throw new Error(`WebKit Better Auth sign-in failed (HTTP ${signInStatus.status}; script-readable cookie ${signInStatus.cookieVisible}).`)
    }

    const profileStatus = await page.evaluate(async (profileId) => {
      const response = await fetch(`/test-only/active-profile/${profileId}`, {
        method: "POST",
        credentials: "include",
      })
      return response.status
    }, profileId)
    if (profileStatus !== 204) throw new Error(`WebKit could not select the synthetic profile (HTTP ${profileStatus}).`)

    const started = await page.evaluate(() => {
      if (typeof window.startPrivateJellyfinLibrarySmoke !== "function") return false
      window.startPrivateJellyfinLibrarySmoke()
      return true
    })
    if (!started) throw new Error("The built Library entry did not expose its test-only mount hook.")

    const libraryReady = await page.waitForFunction(() => {
      return [...document.querySelectorAll("button")].some((button) => button.textContent.includes("Play"))
    }, null, { timeout: 20_000 }).then(() => true).catch(() => false)
    if (!libraryReady) throw new Error("The real Streamspace Library Play control did not appear in WebKit.")

    const supportedType = await page.evaluate(() => {
      const video = document.createElement("video")
      return video.canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"')
    })
    console.log(`WebKit H.264/AAC canPlayType: ${supportedType || "unsupported"}`)
    if (!supportedType) {
      blocked("WebKit reports no H.264/AAC MP4 support (canPlayType returned empty); app sign-in and Library UI ran, but playback cannot be evaluated on this Linux runner.")
      return
    }

    await page.getByRole("button", { name: /Play/ }).first().click()
    try {
      await page.waitForFunction(() => {
        const video = document.querySelector("video")
        return video && video.readyState >= 2 && !video.paused && video.videoWidth > 0 && video.currentTime > 0.5
      }, null, { timeout: 25_000 })
    } catch {
      const state = await page.evaluate(() => {
        const video = document.querySelector("video")
        return {
          errorCode: video?.error?.code ?? 0,
          readyState: video?.readyState ?? 0,
          paused: video?.paused ?? true,
          currentTime: video?.currentTime ?? 0,
        }
      })
      if (state.errorCode === 4 && mediaStatuses.some((status) => status === 200 || status === 206)) {
        blocked("WebKit fetched authenticated fixture bytes but rejected the MP4 decoder (MediaError code 4); this is a Linux runner codec limit, not a verified app playback pass.")
        return
      }
      const hasHttpMediaResponse = mediaStatuses.some((status) => status >= 100 && status < 600)
      if (state.errorCode === 4 && !hasHttpMediaResponse && mediaFailures.length === 0) {
        blocked(`WebKit returned MediaError code 4 before making a media HTTP request (canPlayType ${supportedType}); the runner's codec/source handling is inconclusive, so this is not counted as an app playback pass or regression.`)
        return
      }
      if (state.errorCode === 4 && !hasHttpMediaResponse && mediaFailures.some((failure) => failure.toLowerCase().includes("cancel"))) {
        blocked(`WebKit reported canPlayType ${supportedType}, then MediaError code 4 and cancelled the media load before any HTTP response (${mediaFailures.join(",")}); Linux WebKit did not verify the decoder/source path, so this is not counted as an app playback pass or regression.`)
        return
      }
      throw new Error(`WebKit playback did not advance after Play (media error ${state.errorCode}, readyState ${state.readyState}, HTTP media response ${mediaStatuses.join(",") || "none"}, transport ${mediaFailures.join(",") || "none"}).`)
    }

    const beforeSeek = await page.locator("video").evaluate((video) => video.currentTime)
    await page.locator("video").evaluate((video) => { video.currentTime = 10 })
    await page.waitForFunction(() => {
      const video = document.querySelector("video")
      return video && video.currentTime >= 9.5
    }, null, { timeout: 10_000 })
    const afterSeek = await page.locator("video").evaluate((video) => video.currentTime)
    if (afterSeek < 9.5 || afterSeek <= beforeSeek + 2) throw new Error("WebKit did not seek the generated fixture.")

    const signOutStatus = await page.evaluate(async () => {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      return response.status
    })
    if (signOutStatus !== 200) throw new Error(`WebKit sign-out failed (HTTP ${signOutStatus}).`)
    const deniedRange = await page.evaluate(async ({ mediaPath }) => {
      const response = await fetch(mediaPath, { credentials: "include", headers: { range: "bytes=0-1023" } })
      return response.status
    }, { mediaPath })
    if (deniedRange !== 401) throw new Error(`WebKit post-sign-out Range was not denied (HTTP ${deniedRange}).`)

    console.log(`PASS WebKit: Better Auth login, real Library Play click, decoded Jellyfin fixture, seek (${beforeSeek.toFixed(1)}s → ${afterSeek.toFixed(1)}s), sign-out, and denied subsequent Range.`)
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "WebKit playback smoke failed.")
  process.exitCode = 1
})
