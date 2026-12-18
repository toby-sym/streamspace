import React from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Player } from "../player"
import { initializeCore } from "../../lib/core"
import "../../styles.css"

// API data is synthetic. Keep local module/WASM requests on Vite's normal path.
const localModuleFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const requestUrl = input instanceof Request ? input.url : String(input)
  if (!new URL(requestUrl, window.location.href).pathname.startsWith("/v1/")) {
    return localModuleFetch(input, init)
  }
  return new Response(JSON.stringify({ item: null }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
}

document.addEventListener(
  "error",
  (event) => {
    if (event.target instanceof HTMLMediaElement) event.stopImmediatePropagation()
  },
  true,
)

localStorage.setItem(
  "conduit.device-preferences.v1",
  JSON.stringify({ webEngine: false, autoplay: false }),
)

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

function Fixture() {
  return (
    <QueryClientProvider client={queryClient}>
      <Player
        url={`${window.location.origin}/synthetic-track-only.mp4`}
        type="movie"
        videoId="track-fixture"
        profileId="fixture-profile"
        progressMetadata={{ mediaType: "movie", mediaId: "track-fixture", name: "Track fixture" }}
        addons={[]}
        onClose={() => undefined}
      />
    </QueryClientProvider>
  )
}

const root = createRoot(document.getElementById("root")!)
void initializeCore().then(() => root.render(<Fixture />))

window.setTimeout(() => {
  const video = document.querySelector("video")
  if (!video) return
  Object.defineProperty(video, "audioTracks", {
    configurable: true,
    value: [
      { label: "English", language: "en", enabled: true },
      { label: "Français", language: "fr", enabled: false },
    ],
  })
  video.addTextTrack("captions", "English", "en").mode = "showing"
  video.dispatchEvent(new Event("loadedmetadata"))
}, 100)
