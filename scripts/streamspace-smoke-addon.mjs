import { spawnSync } from "node:child_process"
import { createReadStream } from "node:fs"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"

let suppliedVideo
let listenPort = 4174
let scenario = "movie"
const args = process.argv.slice(2)
for (let index = 0; index < args.length; index += 1) {
  const argument = args[index]
  if (argument === "--video" && args[index + 1]) {
    suppliedVideo = args[++index]
  } else if (argument === "--port" && args[index + 1]) {
    listenPort = Number(args[++index])
    if (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) {
      throw new Error("Port must be an integer between 0 and 65535")
    }
  } else if (argument === "--scenario" && args[index + 1]) {
    scenario = args[++index]
    if (scenario !== "movie" && scenario !== "episode-recovery") {
      throw new Error("Scenario must be movie or episode-recovery")
    }
  } else {
    console.error(
      "Usage: node scripts/streamspace-smoke-addon.mjs [--port 4174] [--scenario movie|episode-recovery] [--video /path/to/local-video.mp4]",
    )
    process.exit(2)
  }
}

const temporaryDirectory = suppliedVideo
  ? undefined
  : await mkdtemp(path.join(os.tmpdir(), "streamspace-smoke-"))
const videoPath = suppliedVideo
  ? path.resolve(suppliedVideo)
  : path.join(temporaryDirectory, "smoke.mp4")

try {
  if (!suppliedVideo) {
    const generated = spawnSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=navy:s=640x360:r=24",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000",
        "-t",
        "30",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        videoPath,
      ],
      { encoding: "utf8" },
    )
    if (generated.error || generated.status !== 0) {
      throw new Error(
        generated.error?.message ??
          (generated.stderr.trim() || "ffmpeg could not create the fixture"),
      )
    }
  }

  const videoInfo = await stat(videoPath)
  if (!videoInfo.isFile() || videoInfo.size === 0) {
    throw new Error(`Video fixture is missing or empty: ${videoPath}`)
  }

  const episodeRecovery = scenario === "episode-recovery"
  const mediaType = episodeRecovery ? "series" : "movie"
  const catalogId = "local-smoke"
  const media = episodeRecovery
    ? {
        id: "streamspace-local-smoke-series",
        type: "series",
        name: "Local Smoke Series",
        description: "Synthetic series for episode source recovery checks",
      }
    : {
        id: "streamspace-local-smoke",
        type: "movie",
        name: "Local Smoke Clip",
        description: "Thirty-second synthetic playback fixture",
      }
  const episode = {
    id: "streamspace-local-smoke-episode-1",
    title: "Episode 1 — Recovery check",
    season: 1,
    episode: 1,
    overview: "Synthetic episode for source recovery checks",
  }
  const manifest = {
    id: episodeRecovery
      ? "org.streamspace.local-recovery-smoke"
      : "org.streamspace.local-smoke",
    version: "1.0.0",
    name: episodeRecovery ? "Local Recovery Fixture" : "Local Smoke Fixture",
    description: episodeRecovery
      ? "A local add-on with a failed and playable episode source"
      : "A local add-on for Streamspace smoke checks",
    resources: ["catalog", "meta", "stream"],
    types: [mediaType],
    catalogs: [
      {
        type: mediaType,
        id: catalogId,
        name: episodeRecovery ? "Local Recovery Fixture" : "Local Smoke Fixture",
        extra: [{ name: "search", isRequired: true }],
      },
    ],
  }

  let origin
  const server = createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*")
    response.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
    response.setHeader("Access-Control-Allow-Headers", "Range, Content-Type")
    response.setHeader(
      "Access-Control-Expose-Headers",
      "Accept-Ranges, Content-Range, Content-Length",
    )
    response.setHeader("Vary", "Origin")

    if (request.method === "OPTIONS") {
      response.writeHead(204).end()
      return
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405).end("Method not allowed")
      return
    }

    const pathname = new URL(request.url ?? "/", origin).pathname
    if (pathname === "/manifest.json") {
      sendJson(response, manifest, request.method)
      return
    }
    if (
      pathname === `/catalog/${mediaType}/${catalogId}.json` ||
      pathname.startsWith(`/catalog/${mediaType}/${catalogId}/search=`)
    ) {
      sendJson(response, { metas: [media] }, request.method)
      return
    }
    if (pathname === `/meta/${mediaType}/${media.id}.json`) {
      sendJson(
        response,
        { meta: { ...media, videos: episodeRecovery ? [episode] : [] } },
        request.method,
      )
      return
    }
    if (episodeRecovery && pathname === `/stream/series/${episode.id}.json`) {
      sendJson(
        response,
        {
          streams: [
            {
              name: "Intentionally failing local source",
              title: "HTTP 503 recovery check",
              description: "This synthetic media endpoint returns HTTP 503",
              url: `${origin}/failed.mp4`,
              behaviorHints: { filename: "failed.mp4" },
            },
            {
              name: "Local generated video",
              title: "Local smoke clip",
              description: "Generated on this machine; direct browser source",
              url: `${origin}/sample.mp4`,
              behaviorHints: { filename: "streamspace-smoke.mp4" },
            },
          ],
        },
        request.method,
      )
      return
    }
    if (!episodeRecovery && pathname === "/stream/movie/streamspace-local-smoke.json") {
      sendJson(
        response,
        {
          streams: [
            {
              name: "Local generated video",
              title: "Local smoke clip",
              description: "Generated on this machine; direct browser source",
              url: `${origin}/sample.mp4`,
              behaviorHints: { filename: "streamspace-smoke.mp4" },
            },
          ],
        },
        request.method,
      )
      return
    }
    if (episodeRecovery && pathname === "/failed.mp4") {
      const failureBody = Buffer.from("Synthetic source intentionally unavailable.")
      response.writeHead(503, {
        "Content-Type": "video/mp4",
        "Content-Length": failureBody.length,
      })
      if (request.method === "HEAD") response.end()
      else response.end(failureBody)
      return
    }
    if (pathname === "/sample.mp4") {
      await sendVideo(response, request, videoPath, videoInfo.size)
      return
    }
    response.writeHead(404).end("Not found")
  })

  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(listenPort, "127.0.0.1", resolve)
  })
  const address = server.address()
  if (!address || typeof address === "string")
    throw new Error("Could not determine fixture server address")
  origin = `http://127.0.0.1:${address.port}`

  console.log(`Local smoke manifest: ${origin}/manifest.json`)
  console.log(`Direct video URL: ${origin}/sample.mp4`)
  if (episodeRecovery) console.log(`Intentional failing source: ${origin}/failed.mp4 (HTTP 503)`)
  console.log(`Video fixture: ${videoPath}`)
  console.log("Press Ctrl+C to stop the server and remove a generated fixture.")

  let stopping = false
  const stop = async (status = 0) => {
    if (stopping) return
    stopping = true
    await new Promise((resolve) => server.close(resolve))
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true })
    process.exit(status)
  }
  process.on("SIGINT", () => void stop())
  process.on("SIGTERM", () => void stop())
} catch (error) {
  if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true })
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}

function sendJson(response, value, method) {
  const body = Buffer.from(JSON.stringify(value))
  response.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
  })
  response.end(method === "HEAD" ? undefined : body)
}

async function sendVideo(response, request, filename, size) {
  const range = request.headers.range
  if (!range) {
    response.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Length": size,
      "Accept-Ranges": "bytes",
    })
    if (request.method === "HEAD") response.end()
    else createReadStream(filename).pipe(response)
    return
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(range)
  if (!match || (!match[1] && !match[2])) {
    response.writeHead(416, { "Content-Range": `bytes */${size}` }).end()
    return
  }
  const suffixLength = !match[1] ? Number(match[2]) : undefined
  if (suffixLength === 0) {
    response.writeHead(416, { "Content-Range": `bytes */${size}` }).end()
    return
  }
  const start = suffixLength === undefined ? Number(match[1]) : Math.max(size - suffixLength, 0)
  const requestedEnd = suffixLength === undefined && match[2] ? Number(match[2]) : size - 1
  if (start >= size || requestedEnd < start) {
    response.writeHead(416, { "Content-Range": `bytes */${size}` }).end()
    return
  }
  const end = Math.min(requestedEnd, size - 1)
  response.writeHead(206, {
    "Content-Type": "video/mp4",
    "Content-Length": end - start + 1,
    "Content-Range": `bytes ${start}-${end}/${size}`,
    "Accept-Ranges": "bytes",
  })
  if (request.method === "HEAD") response.end()
  else createReadStream(filename, { start, end }).pipe(response)
}
