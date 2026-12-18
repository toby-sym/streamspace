// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WatchProgress } from "../lib/api"
import type { Video } from "../lib/core"
import { EpisodeSelector } from "./episode-selector"

vi.mock("../lib/watch-status", () => ({
  episodeWatchState: (progress?: WatchProgress) =>
    progress?.watched ? "watched" : progress?.positionMs ? "in-progress" : "not-started",
  episodeProgressPercent: (progress?: WatchProgress) =>
    progress?.durationMs ? Math.round((progress.positionMs / progress.durationMs) * 100) : 0,
  seasonWatchVideos: () => [],
  isReleasedEpisode: () => true,
}))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

describe("EpisodeSelector recommendations", () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("lets the episode header scroll away on phone-sized layouts", async () => {
    await act(async () =>
      root.render(
        <EpisodeSelector
          videos={[{ id: "s1e1", season: 1, episode: 1, title: "First episode" }]}
          progress={[]}
          onSeasonChange={() => {}}
          onSelect={() => {}}
        />,
      ),
    )

    const header = host.querySelector<HTMLElement>("[data-episode-selector-header]")!
    const classes = header.className.split(/\s+/)
    expect(classes).toContain("sm:sticky")
    expect(classes).not.toContain("sticky")
  })

  it("keeps the resume cue with the scrolled-to episode in a later season", async () => {
    const videos: Video[] = [
      { id: "s1e1", season: 1, episode: 1, title: "Long opening title" },
      { id: "s1e2", season: 1, episode: 2, title: "The first turn" },
      { id: "s2e1", season: 2, episode: 1, title: "Already watched this season" },
      { id: "s2e2", season: 2, episode: 2, title: "Where the viewer stopped" },
      { id: "s2e3", season: 2, episode: 3, title: "What happens next" },
    ]
    const progress: WatchProgress[] = [
      {
        videoId: "s1e1",
        mediaType: "series",
        mediaId: "long-show",
        name: "Long Show",
        season: 1,
        episode: 1,
        positionMs: 2_400_000,
        durationMs: 2_400_000,
        watched: true,
        updatedAt: "2026-07-01T00:00:00Z",
      },
      {
        videoId: "s1e2",
        mediaType: "series",
        mediaId: "long-show",
        name: "Long Show",
        season: 1,
        episode: 2,
        positionMs: 2_400_000,
        durationMs: 2_400_000,
        watched: true,
        updatedAt: "2026-07-02T00:00:00Z",
      },
      {
        videoId: "s2e1",
        mediaType: "series",
        mediaId: "long-show",
        name: "Long Show",
        season: 2,
        episode: 1,
        positionMs: 2_400_000,
        durationMs: 2_400_000,
        watched: true,
        updatedAt: "2026-07-03T00:00:00Z",
      },
      {
        videoId: "s2e2",
        mediaType: "series",
        mediaId: "long-show",
        name: "Long Show",
        season: 2,
        episode: 2,
        positionMs: 720_000,
        durationMs: 2_400_000,
        watched: false,
        updatedAt: "2026-07-04T00:00:00Z",
      },
    ]

    await act(async () =>
      root.render(
        <EpisodeSelector
          videos={videos}
          progress={progress}
          media={{ type: "series", id: "long-show", name: "Long Show" }}
          show={{ name: "Long Show" }}
          season={2}
          autoPositionVideoId="s2e2"
          recommendationLabel="Resume"
          onSeasonChange={() => {}}
          onSelect={() => {}}
        />,
      ),
    )

    const watched = host.querySelector<HTMLButtonElement>('button[data-video-id="s2e1"]')!
    const resume = host.querySelector<HTMLButtonElement>('button[data-video-id="s2e2"]')!
    const next = host.querySelector<HTMLButtonElement>('button[data-video-id="s2e3"]')!
    expect(watched.getAttribute("aria-label")).toContain("Watched")
    expect(resume.textContent).toContain("Resume")
    expect(resume.textContent).toContain("30% watched")
    expect(resume.getAttribute("aria-label")).toContain("Resume episode")
    expect(next.textContent).not.toContain("Resume")
    expect(next.getAttribute("aria-label")).toContain("Not watched")

    resume.focus()
    expect(document.activeElement).toBe(resume)
    expect(host.querySelector('[data-video-id="s1e1"]')).toBeNull()
  })
})
