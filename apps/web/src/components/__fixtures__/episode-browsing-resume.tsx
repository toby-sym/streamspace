import React, { useState } from "react"
import { createRoot } from "react-dom/client"
import type { WatchProgress } from "../../lib/api"
import { initializeCore, type Video } from "../../lib/core"
import { seriesEpisodeRecommendationLabel, selectSeriesVideo } from "../../lib/metadata"
import { EpisodeSelector } from "../episode-selector"
import "../../styles.css"

const videos: Video[] = [
  { id: "s1e1", season: 1, episode: 1, title: "The Signal in the Snow" },
  { id: "s1e2", season: 1, episode: 2, title: "An Intentionally Long Episode Name About the Missing Station" },
  { id: "s1e3", season: 1, episode: 3, title: "A Map Without a Key" },
  { id: "s2e1", season: 2, episode: 1, title: "The Last Thing They Remembered" },
  { id: "s2e2", season: 2, episode: 2, title: "Where the Viewer Stopped" },
  { id: "s2e3", season: 2, episode: 3, title: "What Happens Next" },
  { id: "s2e4", season: 2, episode: 4, title: "The Open Door" },
]

const progress: WatchProgress[] = [
  { videoId: "s1e1", mediaType: "series", mediaId: "long-show", name: "The Long Example Series", season: 1, episode: 1, positionMs: 2_400_000, durationMs: 2_400_000, watched: true, updatedAt: "2026-07-01T00:00:00Z" },
  { videoId: "s1e2", mediaType: "series", mediaId: "long-show", name: "The Long Example Series", season: 1, episode: 2, positionMs: 2_400_000, durationMs: 2_400_000, watched: true, updatedAt: "2026-07-02T00:00:00Z" },
  { videoId: "s2e1", mediaType: "series", mediaId: "long-show", name: "The Long Example Series", season: 2, episode: 1, positionMs: 2_400_000, durationMs: 2_400_000, watched: true, updatedAt: "2026-07-03T00:00:00Z" },
  { videoId: "s2e2", mediaType: "series", mediaId: "long-show", name: "The Long Example Series", season: 2, episode: 2, positionMs: 720_000, durationMs: 2_400_000, watched: false, updatedAt: "2026-07-04T00:00:00Z" },
]

const target = selectSeriesVideo(videos, progress, undefined, new Date("2026-07-30T12:00:00Z"))
const recommendation = target
  ? seriesEpisodeRecommendationLabel(progress, target, "long-show", true)
  : undefined

function Fixture() {
  const [season, setSeason] = useState(target?.season ?? 1)
  return (
    <main className="min-h-dvh bg-zinc-950 p-2 text-white sm:p-5">
      <p className="mb-2 text-xs text-zinc-400">Local synthetic episode and profile progress fixture</p>
      <div className="mx-auto h-[calc(100dvh-3.5rem)] max-w-2xl">
        <EpisodeSelector
          className="h-full w-full"
          videos={videos}
          progress={progress}
          media={{ type: "series", id: "long-show", name: "The Long Example Series" }}
          show={{ name: "The Long Example Series", description: "A synthetic series with several seasons, saved progress, and unwatched episodes." }}
          season={season}
          autoPositionVideoId={target?.id}
          recommendationLabel={recommendation}
          onSeasonChange={setSeason}
          onSelect={() => {}}
        />
      </div>
    </main>
  )
}

void initializeCore().then(() => createRoot(document.getElementById("root")!).render(<Fixture />))
