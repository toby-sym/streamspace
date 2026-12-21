import { useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { AlertCircle, Film, LoaderCircle, Play } from "lucide-react"
import { api, type JellyfinLibraryItem } from "../lib/api"
import { Button } from "./ui/button"
import { Card } from "./ui/card"

export function JellyfinLibraryPreview({
  profileId,
  privatePlaybackEnabled = false,
}: {
  profileId: string
  /** Only a physically separate private test app composition may opt in. */
  privatePlaybackEnabled?: boolean
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const previousProfileId = useRef(profileId)
  const [playingItem, setPlayingItem] = useState<JellyfinLibraryItem | null>(null)
  const [playbackError, setPlaybackError] = useState<string | null>(null)
  useEffect(() => {
    if (previousProfileId.current === profileId) return
    previousProfileId.current = profileId
    setPlayingItem(null)
    setPlaybackError(null)
    if (videoRef.current) {
      videoRef.current.pause()
      videoRef.current.removeAttribute("src")
      videoRef.current.load()
    }
  }, [profileId])

  function playItem(item: JellyfinLibraryItem) {
    const video = videoRef.current
    if (!privatePlaybackEnabled || !video) return
    setPlayingItem(item)
    setPlaybackError(null)
    video.src = `/private/jellyfin/${encodeURIComponent(profileId)}/${encodeURIComponent(item.id)}`
    video.load()
    void video.play().catch(() => {
      setPlaybackError("Playback did not start. Use the video controls to try again.")
    })
  }

  const library = useQuery({
    queryKey: ["jellyfin-library", profileId],
    queryFn: () =>
      api<{ state: "ready" | "profile-unlinked"; items: JellyfinLibraryItem[] }>(
        `/v1/profiles/${profileId}/jellyfin/library`,
      ),
  })

  const statusCode = apiStatusCode(library.error)
  return (
    <section aria-labelledby="jellyfin-library-heading" className="mt-8">
      <div className="mb-2 flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 id="jellyfin-library-heading" className="text-sm font-semibold text-zinc-100">
            Jellyfin library <span className="ml-1 text-xs font-normal text-zinc-500">preview</span>
          </h2>
          <p className="mt-0.5 text-xs leading-5 text-zinc-400">
            {privatePlaybackEnabled
              ? "Private direct MP4 playback trial for this Streamspace profile."
              : "Read-only title browse for this Streamspace profile. Playback is not connected yet."}
          </p>
        </div>
      </div>

      <Card className="p-4 sm:p-5">
        {library.isLoading && (
          <p className="flex items-center gap-2 text-sm text-zinc-400" role="status">
            <LoaderCircle className="animate-spin text-amber-400" size={17} />
            Loading the configured Jellyfin library…
          </p>
        )}
        {library.isError && statusCode === 404 && (
          <p className="text-sm text-zinc-400" role="status">
            Jellyfin is not configured for this Streamspace server.
          </p>
        )}
        {library.isSuccess && library.data.state === "profile-unlinked" && (
          <p className="text-sm text-zinc-400" role="status">
            This Streamspace profile is not linked to a Jellyfin user.
          </p>
        )}
        {library.isError && statusCode !== 404 && (
          <div className="flex flex-wrap items-center justify-between gap-3" role="alert">
            <p className="flex min-w-0 items-center gap-2 text-sm text-red-200">
              <AlertCircle className="shrink-0" size={17} />
              The configured Jellyfin library is unavailable.
            </p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void library.refetch()}
              disabled={library.isFetching}
            >
              {library.isFetching ? "Trying again…" : "Retry"}
            </Button>
          </div>
        )}
        {library.isSuccess && library.data.state === "ready" && library.data.items.length === 0 && (
          <p className="text-sm text-zinc-400" role="status">
            No movies are available in the configured Jellyfin library for this profile.
          </p>
        )}
        {library.isSuccess && library.data.state === "ready" && library.data.items.length > 0 && (
          <>
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {library.data.items.slice(0, 12).map((item) => (
                <li
                  key={item.id}
                  className="flex min-w-0 items-start gap-3 rounded-xl border border-zinc-800 bg-zinc-950/50 p-3"
                >
                  <Film className="mt-0.5 shrink-0 text-amber-400" size={17} aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-zinc-100">{item.name}</p>
                    {(item.releaseInfo || item.runtime) && (
                      <p className="mt-1 text-xs text-zinc-400">
                        {[item.releaseInfo, item.runtime].filter(Boolean).join(" · ")}
                      </p>
                    )}
                    <p className="mt-1 text-xs text-zinc-500">
                      {privatePlaybackEnabled ? "Private direct MP4 trial" : "Browse only · playback not connected"}
                    </p>
                    {privatePlaybackEnabled && (
                      <Button
                        className="mt-2"
                        size="sm"
                        onClick={() => playItem(item)}
                      >
                        <Play size={15} aria-hidden="true" />
                        <span className="ml-1">Play</span>
                        <span className="sr-only"> {item.name}</span>
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {library.data.items.length > 12 && (
              <p className="mt-3 text-xs text-zinc-500">
                Showing 12 of {library.data.items.length} titles in this preview.
              </p>
            )}
            {privatePlaybackEnabled && (
              <div className="mt-4">
                {playingItem && (
                  <p className="mb-2 text-sm text-zinc-300" role="status">
                    Playing {playingItem.name} from this private Jellyfin trial.
                  </p>
                )}
                {playbackError && <p className="mb-2 text-sm text-amber-200" role="alert">{playbackError}</p>}
                <video
                  ref={videoRef}
                  className={playingItem ? "w-full rounded-lg bg-black" : "hidden"}
                  controls
                  playsInline
                  preload="none"
                  aria-label={playingItem ? `Jellyfin playback: ${playingItem.name}` : "Jellyfin playback"}
                  onError={() => setPlaybackError("This direct MP4 could not be played by the browser.")}
                />
              </div>
            )}
          </>
        )}
      </Card>
    </section>
  )
}

function apiStatusCode(error: unknown): number | undefined {
  if (!(error instanceof Error)) return undefined
  try {
    const value = JSON.parse(error.message) as { statusCode?: unknown }
    return typeof value.statusCode === "number" ? value.statusCode : undefined
  } catch {
    return undefined
  }
}
