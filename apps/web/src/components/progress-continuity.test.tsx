// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WatchProgress } from "../lib/api"
import { usePlaybackProgress } from "../lib/progress"
import { ContinueWatching, useProgressList } from "./progress-view"

const mocks = vi.hoisted(() => ({ api: vi.fn(), coreValue: vi.fn() }))

vi.mock("../lib/api", async (original) => {
  const actual = await original<object>()
  return {
    ...actual,
    api: async (path: string, init?: RequestInit) => mocks.api(path, init),
  }
})

vi.mock("../lib/core", async (original) => {
  const actual = await original<object>()
  return {
    ...actual,
    coreValue: (action: { type?: string; progress?: unknown[] }) => mocks.coreValue(action),
  }
})

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true

const accountId = "account-one"
const profileOne = "profile-one"
const profileTwo = "profile-two"
const videoId = "episode-one"
const metadata = {
  mediaType: "series",
  mediaId: "show-one",
  name: "Example show",
  videoTitle: "The first episode",
  season: 1,
  episode: 1,
}
const playbackSource = { addonId: "addon-one", sourceKey: "source-one", kind: "url" as const }

function ContinueList({ profileId, onSelect }: {
  profileId: string
  onSelect: (progress: WatchProgress) => void
}) {
  const { data = [] } = useProgressList(profileId, "continue")
  return (
    <section data-profile={profileId}>
      {data.length ? (
        <ContinueWatching
          items={data}
          addons={[]}
          profileId={profileId}
          onSelect={(_item, _videoId, progress) => {
            if (progress) onSelect(progress)
          }}
          onSeeMore={() => undefined}
        />
      ) : (
        <p>Nothing saved for {profileId}</p>
      )}
    </section>
  )
}

describe("playback progress continuity", () => {
  let host: HTMLDivElement
  let root: Root
  let queryClient: QueryClient
  const rows = new Map<string, WatchProgress[]>()
  const onSelect = vi.fn<(progress: WatchProgress) => void>()

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    rows.clear()
    onSelect.mockClear()
    mocks.api.mockReset()
    mocks.coreValue.mockImplementation((action: { type?: string; progress?: unknown[] }) => {
      if (action.type === "groupContinueWatching") return action.progress?.map((_, index) => index) ?? []
      if (action.type === "continueWatching") return { kind: "in-progress" }
      return null
    })
    mocks.api.mockImplementation(async (path: string, init?: RequestInit) => {
      const url = new URL(path, "http://streamspace.test")
      const profileId = url.pathname.match(/\/profiles\/([^/]+)\/progress/)?.[1]
      if (url.pathname.endsWith("/library")) return { items: [] }
      if (init?.method === "POST") {
        const { operation } = JSON.parse(String(init.body)) as {
          operation: {
            identity: WatchProgress
            name: string
            videoTitle?: string
            positionMs: number
            durationMs: number
            watched: boolean
            playbackSource?: WatchProgress["playbackSource"]
          }
        }
        const row: WatchProgress = {
          ...operation.identity,
          name: operation.name,
          videoTitle: operation.videoTitle,
          positionMs: operation.positionMs,
          durationMs: operation.durationMs,
          watched: operation.watched,
          playbackSource: operation.playbackSource,
          updatedAt: new Date().toISOString(),
        }
        rows.set(profileId!, [row])
        return { accepted: true, generation: 1, revision: 1 }
      }
      if (url.searchParams.has("view")) return { items: rows.get(profileId!) ?? [] }
      const item = rows.get(profileId!)?.find((row) => row.videoId === url.pathname.split("/").at(-1))
      return { item: item ?? null }
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    queryClient.clear()
    host.remove()
  })

  it("shows the final saved position only in its profile's Continue Watching list", async () => {
    let save: ((position: number, duration: number, force?: boolean) => Promise<void>) | undefined
    function SaveCheckpoint() {
      save = usePlaybackProgress(profileOne, videoId, metadata, playbackSource, accountId).save
      return null
    }

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <SaveCheckpoint />
          <ContinueList profileId={profileOne} onSelect={onSelect} />
          <ContinueList profileId={profileTwo} onSelect={onSelect} />
        </QueryClientProvider>,
      )
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    expect(host.textContent).toContain(`Nothing saved for ${profileOne}`)
    expect(host.textContent).toContain(`Nothing saved for ${profileTwo}`)

    await act(async () => {
      await save?.(60, 120, true)
    })

    const profileOneList = host.querySelector<HTMLElement>(`[data-profile="${profileOne}"]`)!
    const resume = profileOneList.querySelector<HTMLButtonElement>(
      '[aria-label="Resume Example show"]',
    )
    expect(resume).not.toBeNull()
    expect(profileOneList.textContent).toContain("1 min left")
    expect(profileOneList.querySelector('[data-resume-indicator]')).not.toBeNull()
    const progressBar = profileOneList.querySelector<HTMLElement>(".bg-amber-400")
    expect(progressBar?.style.width).toBe("50%")
    expect(host.textContent).toContain(`Nothing saved for ${profileTwo}`)

    await act(async () => resume?.click())
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        videoId,
        positionMs: 60_000,
        durationMs: 120_000,
        playbackSource,
      }),
    )
  })
})
