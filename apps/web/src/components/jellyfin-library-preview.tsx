import { useEffect, useRef, useState } from "react"
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertCircle, Film, LoaderCircle, Play } from "lucide-react"
import { api, type JellyfinLibraryItem, type WatchProgress } from "../lib/api"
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
  const queryClient = useQueryClient()
  const previousProfileId = useRef(profileId)
  const currentProfileId = useRef(profileId)
  const activeItemId = useRef<string | null>(null)
  const progressSession = useRef<{ profileId: string; itemId: string; sessionId: string; sequence: number; lastSavedAt: number } | null>(null)
  currentProfileId.current = profileId
  const [playingItem, setPlayingItem] = useState<JellyfinLibraryItem | null>(null)
  const [playbackError, setPlaybackError] = useState<string | null>(null)
  useEffect(() => {
    if (previousProfileId.current === profileId) return
    previousProfileId.current = profileId
    activeItemId.current = null
    progressSession.current = null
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
    activeItemId.current = item.id
    progressSession.current = { profileId, itemId: item.id, sessionId: crypto.randomUUID(), sequence: 0, lastSavedAt: 0 }
    setPlaybackError(null)
    video.src = `/private/jellyfin/${encodeURIComponent(profileId)}/${encodeURIComponent(item.id)}`
    video.load()
    // Start playback within the user's click activation. Resume metadata loads
    // alongside playback so Safari does not lose the gesture before play().
    void video.play().catch(() => {
      setPlaybackError("Playback did not start. Use the video controls to try again.")
    })
    void api<{ item: { positionMs: number; durationMs: number } | null }>(
      `/private/jellyfin/${encodeURIComponent(profileId)}/${encodeURIComponent(item.id)}/progress`,
    ).then(async ({ item: progress }) => {
      if (
        !progress ||
        progress.positionMs < 1000 ||
        progress.positionMs >= progress.durationMs ||
        currentProfileId.current !== profileId ||
        activeItemId.current !== item.id ||
        videoRef.current !== video
      ) return
      if (video.readyState < 1) {
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, 5000)
          video.addEventListener("loadedmetadata", () => {
            window.clearTimeout(timer)
            resolve()
          }, { once: true })
        })
      }
      if (
        currentProfileId.current === profileId &&
        activeItemId.current === item.id &&
        videoRef.current === video &&
        Number.isFinite(video.duration) &&
        progress.positionMs < video.duration * 1000
      ) video.currentTime = progress.positionMs / 1000
    }).catch(() => undefined)
  }

  function saveProgress(item: JellyfinLibraryItem, force = false) {
    const video = videoRef.current
    const checkpoint = progressSession.current
    if (
      !privatePlaybackEnabled ||
      !video ||
      !checkpoint ||
      checkpoint.profileId !== profileId ||
      checkpoint.itemId !== item.id ||
      currentProfileId.current !== profileId ||
      activeItemId.current !== item.id ||
      !Number.isFinite(video.duration) ||
      video.duration <= 0
    ) return
    const now = Date.now()
    if (!force && now - checkpoint.lastSavedAt < 5000) return
    checkpoint.lastSavedAt = now
    checkpoint.sequence += 1
    void api<{ item: WatchProgress }>(
      `/private/jellyfin/${encodeURIComponent(profileId)}/${encodeURIComponent(item.id)}/progress`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: item.name,
          positionMs: Math.floor(video.currentTime * 1000),
          durationMs: Math.floor(video.duration * 1000),
          checkpointSessionId: checkpoint.sessionId,
          checkpointSequence: checkpoint.sequence,
          checkpointUpdatedAt: new Date(now).toISOString(),
        }),
      },
    ).then(({ item: saved }) => {
      if (
        force &&
        currentProfileId.current === profileId &&
        activeItemId.current === item.id
      ) {
        queryClient.setQueryData(
          ["private-jellyfin-progress", profileId, item.id],
          { item: saved },
        )
      }
    }).catch(() => undefined)
  }

  const library = useQuery({
    queryKey: ["jellyfin-library", profileId],
    queryFn: () =>
      api<{ state: "ready" | "profile-unlinked"; items: JellyfinLibraryItem[] }>(
        `/v1/profiles/${profileId}/jellyfin/library`,
      ),
  })

  const visibleItems =
    library.isSuccess && library.data.state === "ready" ? library.data.items.slice(0, 12) : []
  const progressQueries = useQueries({
    queries: privatePlaybackEnabled
      ? visibleItems.map((item) => ({
          queryKey: ["private-jellyfin-progress", profileId, item.id],
          queryFn: () =>
            api<{ item: WatchProgress | null }>(
              `/private/jellyfin/${encodeURIComponent(profileId)}/${encodeURIComponent(item.id)}/progress`,
            ),
        }))
      : [],
  })
  const progressByItem = new Map(
    visibleItems.map((item, index) => [item.id, progressQueries[index]?.data?.item ?? null]),
  )
  const continueItems = visibleItems
    .flatMap((item, index) => {
      const progress = progressQueries[index]?.data?.item
      return progress &&
        progress.continueWatching &&
        !progress.dismissed &&
        !progress.watched &&
        progress.positionMs >= 1000 &&
        progress.durationMs > 0
        ? [{ item, progress }]
        : []
    })
    .sort((left, right) => Date.parse(right.progress.updatedAt) - Date.parse(left.progress.updatedAt))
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
              ? "Private-network playback for this profile. Open Streamspace through the configured private HTTPS entry; media does not fall back through the public route."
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
            {privatePlaybackEnabled && continueItems.length > 0 && (
              <section aria-labelledby="jellyfin-continue-watching" className="mb-4 rounded-xl border border-amber-400/20 bg-amber-400/[0.04] p-3">
                <h3 id="jellyfin-continue-watching" className="mb-2 text-sm font-semibold text-zinc-100">
                  Continue Watching
                </h3>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {continueItems.map(({ item, progress }) => (
                    <li key={item.id} className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
                      <Button
                        className="w-full justify-start"
                        size="sm"
                        aria-label={`Resume ${item.name}`}
                        onClick={() => playItem(item)}
                      >
                        <Play size={15} aria-hidden="true" />
                        <span className="ml-1 truncate">Resume {item.name}</span>
                      </Button>
                      <div
                        role="progressbar"
                        aria-label={`${item.name} watched`}
                        aria-valuemin={0}
                        aria-valuemax={progress.durationMs}
                        aria-valuenow={progress.positionMs}
                        className="mt-2 h-1 overflow-hidden rounded bg-white/15"
                      >
                        <span
                          className="block h-full bg-amber-400"
                          style={{ width: `${Math.min(100, (progress.positionMs / progress.durationMs) * 100)}%` }}
                        />
                      </div>
                      <p className="mt-1 text-xs text-zinc-400">
                        {formatPlaybackTime(progress.positionMs)} of {formatPlaybackTime(progress.durationMs)}
                      </p>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {visibleItems.map((item) => {
                const progress = progressByItem.get(item.id)
                return (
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
                    {privatePlaybackEnabled && progress?.watched && (
                      <p className="mt-1 text-xs font-medium text-emerald-300" role="status">
                        Completed
                      </p>
                    )}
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
                )
              })}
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
                {playbackError && (
                  <div className="mb-2 flex flex-wrap items-center gap-3" role="alert">
                    <p className="text-sm text-amber-200">{playbackError}</p>
                    {playingItem && (
                      <Button size="sm" variant="secondary" onClick={() => playItem(playingItem)}>
                        Try again
                      </Button>
                    )}
                  </div>
                )}
                <video
                  ref={videoRef}
                  className={playingItem ? "w-full rounded-lg bg-black" : "hidden"}
                  controls
                  playsInline
                  preload="none"
                  aria-label={playingItem ? `Jellyfin playback: ${playingItem.name}` : "Jellyfin playback"}
                  onTimeUpdate={() => playingItem && saveProgress(playingItem)}
                  onPause={() => playingItem && saveProgress(playingItem, true)}
                  onEnded={() => playingItem && saveProgress(playingItem, true)}
                  onError={() => setPlaybackError(
                    "Could not play this private Library item. Check the private-network connection and browser compatibility, then try again.",
                  )}
                />
              </div>
            )}
          </>
        )}
      </Card>
    </section>
  )
}

function formatPlaybackTime(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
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
