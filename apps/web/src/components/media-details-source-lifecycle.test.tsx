// @vitest-environment jsdom

import { act } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { InstalledAddon, WatchProgress } from "../lib/api"
import type { MetaItem, Stream, Video } from "../lib/core"
import { MediaDetails } from "./media-details"

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  loadMeta: vi.fn(),
  loadStreams: vi.fn(),
  openInExternalPlayer: vi.fn(),
  queue: { items: [], set: vi.fn() },
}))

vi.mock("../lib/api", async (original) => ({
  ...(await original<object>()),
  api: mocks.api,
}))

vi.mock("../lib/core", async (original) => ({
  ...(await original<object>()),
  coreValue: (action: { type?: string }) => {
    if (action.type === "supportsResource" || action.type === "isPlayableStreamUrl") return true
    if (action.type === "selectSavedStream" || action.type === "selectSingleStream") return null
    return false
  },
  loadMeta: mocks.loadMeta,
  loadStreams: mocks.loadStreams,
}))

vi.mock("../lib/use-queue", () => ({ useQueueControls: () => mocks.queue }))
vi.mock("../lib/external-player", async (original) => ({
  ...(await original<object>()),
  openInExternalPlayer: mocks.openInExternalPlayer,
}))
vi.mock("./episode-selector", async () => {
  const { createElement } = await import("react")
  return {
    EpisodeSelector: ({
      videos,
      onSelect,
    }: {
      videos: Video[]
      onSelect: (video: Video) => void
    }) =>
      createElement(
        "div",
        null,
        ...videos.map((video) =>
          createElement(
            "button",
            {
              key: video.id,
              type: "button",
              "data-select-episode": video.id,
              onClick: () => onSelect(video),
            },
            `Select ${video.title}`,
          ),
        ),
      ),
  }
})
vi.mock("./player", () => ({ Player: () => null }))
vi.mock("./library-toggle", () => ({ LibraryToggle: () => null, EpisodeWatchAction: () => null }))
vi.mock("./queue", () => ({ QueueToggle: () => null }))
vi.mock("./watch-party-dialog", () => ({
  createWatchPartySession: vi.fn(),
  WatchPartyDialog: () => null,
  mediaForParty: (
    metadata: { mediaType: string; mediaId: string; name: string },
    videoId: string,
  ) => ({
    mediaType: metadata.mediaType,
    mediaId: metadata.mediaId,
    name: metadata.name,
    videoId,
  }),
}))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const videos: Video[] = [
  { id: "episode-1", title: "Episode One", season: 1, episode: 1 },
  { id: "episode-2", title: "Episode Two", season: 1, episode: 2 },
]

const metadata: MetaItem = {
  id: "fixture-series",
  type: "series",
  name: "Fixture Series",
  videos,
}

const item = { id: "fixture-series", type: "series", name: "Fixture Series" }

function addon(id: string): InstalledAddon {
  return {
    id,
    manifestId: id,
    manifestUrl: `https://${id}.fixture.invalid/manifest.json`,
    position: 0,
    enabled: true,
    manifest: {
      id,
      version: "1",
      name: `Add-on ${id.toUpperCase()}`,
      resources: ["meta", "stream"],
      types: ["series"],
      catalogs: [],
    },
  }
}

function stream(addonId: string, videoId: string): Stream {
  return {
    name: `Source ${addonId.toUpperCase()} ${videoId}`,
    url: `https://media.fixture.invalid/${addonId}/${videoId}.mp4`,
  }
}

describe("MediaDetails source lifecycle", () => {
  let host: HTMLDivElement
  let root: Root
  let client: QueryClient

  beforeEach(() => {
    localStorage.clear()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    mocks.api.mockResolvedValue({ items: [] })
    mocks.loadMeta.mockResolvedValue(metadata)
    mocks.loadStreams.mockImplementation(async (url: string, _type: string, videoId: string) => {
      const addonId = url.startsWith("https://addon-b.") ? "addon-b" : "addon-a"
      return [stream(addonId, videoId)]
    })
    mocks.openInExternalPlayer.mockRejectedValue(new Error("No external player"))
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    client.clear()
    host.remove()
    mocks.api.mockReset()
    mocks.loadMeta.mockReset()
    mocks.loadStreams.mockReset()
    mocks.openInExternalPlayer.mockReset()
    mocks.queue.set.mockReset()
  })

  async function render(
    addons = [addon("addon-a"), addon("addon-b")],
    options: {
      autoResumeOnOpen?: boolean
      initialVideoId?: string
      initialProgress?: WatchProgress
    } = {},
  ) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <MediaDetails
            item={item}
            addons={addons}
            profileId="fixture-profile"
            initialVideoId={options.initialVideoId}
            initialProgress={options.initialProgress}
            autoResumeOnOpen={options.autoResumeOnOpen ?? false}
            onClose={() => undefined}
            onPlayQueued={() => undefined}
          />
        </QueryClientProvider>,
      )
    })
    await settle()
  }

  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  }

  async function click(selector: string) {
    const button = host.querySelector<HTMLButtonElement>(selector)
    expect(button, `${selector}\n${host.innerHTML}`).toBeTruthy()
    await act(async () => button!.click())
    await settle()
  }

  async function clickText(text: string) {
    const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.trim() === text,
    )
    expect(button, `${text}\n${host.innerHTML}`).toBeTruthy()
    await act(async () => button!.click())
    await settle()
  }

  it("clears a source error when a new episode is selected", async () => {
    await render()
    await click('[data-select-episode="episode-1"]')

    await click('[aria-label="Open Source ADDON-A episode-1 in external player"]')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "No external player could open this source.",
    )

    await click('[aria-label="Back to series episodes"]')
    await click('[data-select-episode="episode-2"]')

    expect(host.textContent).toContain("Episode Two")
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it("keeps long episode details reachable in a contained vertical scroll pane", async () => {
    const longTitle =
      "An intentionally long synthetic episode title that must remain reachable on a phone"
    mocks.loadMeta.mockResolvedValue({
      ...metadata,
      name: "A deliberately long synthetic series name for narrow layouts",
      videos: [{ ...videos[0], title: longTitle }],
    })

    await render()
    await click('[data-select-episode="episode-1"]')

    const detailsPane = host.querySelector('[role="dialog"] main > div')
    expect(detailsPane?.classList.contains("overflow-y-auto")).toBe(true)
    expect(detailsPane?.classList.contains("overflow-x-hidden")).toBe(true)
    expect(detailsPane?.classList.contains("overscroll-contain")).toBe(true)
    expect(host.textContent).toContain(longTitle)
  })

  it("ignores a late external-player failure after changing episodes", async () => {
    let rejectExternal!: (error: Error) => void
    mocks.openInExternalPlayer.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectExternal = reject
        }),
    )

    await render()
    await click('[data-select-episode="episode-1"]')
    await click('[aria-label="Open Source ADDON-A episode-1 in external player"]')

    await click('[aria-label="Back to series episodes"]')
    await click('[data-select-episode="episode-2"]')
    await act(async () => rejectExternal(new Error("No external player")))
    await settle()

    expect(host.textContent).toContain("Episode Two")
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it("does not show a late source response for the previous episode", async () => {
    let resolveEpisodeOne!: (streams: Stream[]) => void
    mocks.loadStreams.mockImplementation(async (_url: string, _type: string, videoId: string) => {
      if (videoId === "episode-1") {
        return new Promise<Stream[]>((resolve) => {
          resolveEpisodeOne = resolve
        })
      }
      return [stream("addon-a", videoId)]
    })

    await render([addon("addon-a")])
    await click('[data-select-episode="episode-1"]')
    expect(resolveEpisodeOne).toBeTypeOf("function")

    await click('[aria-label="Back to series episodes"]')
    await click('[data-select-episode="episode-2"]')
    expect(host.textContent).toContain("Source ADDON-A episode-2")

    await act(async () => resolveEpisodeOne([stream("addon-a", "episode-1")]))
    await settle()

    expect(host.textContent).toContain("Source ADDON-A episode-2")
    expect(host.textContent).not.toContain("Source ADDON-A episode-1")
  })

  it("clears a source error when the add-on filter changes", async () => {
    await render()
    await click('[data-select-episode="episode-1"]')
    await click('[aria-label="Open Source ADDON-A episode-1 in external player"]')
    expect(host.querySelector('[role="alert"]')).not.toBeNull()

    await click('[aria-label="Show sources from Add-on ADDON-B"]')

    expect(host.textContent).toContain("Source ADDON-B episode-1")
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it("recovers the source list after a provider failure and retry", async () => {
    mocks.loadStreams
      .mockRejectedValueOnce(new Error("Fixture provider offline"))
      .mockResolvedValueOnce([stream("addon-a", "episode-1")])

    await render([addon("addon-a")])
    await click('[data-select-episode="episode-1"]')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("CORS")

    await clickText("Try again")

    expect(host.textContent).toContain("Source ADDON-A episode-1")
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it("labels reachable sources and distinguishes a failed add-on in mixed results", async () => {
    mocks.loadStreams.mockImplementation(async (url: string, _type: string, videoId: string) => {
      if (url.startsWith("https://addon-b.")) {
        throw new Error("Failed to fetch https://addon-b.fixture.invalid/manifest.json?auth=private")
      }
      return [stream("addon-a", videoId)]
    })

    await render()
    await click('[data-select-episode="episode-1"]')

    expect(host.textContent).toContain("Source ADDON-A episode-1")
    expect(host.querySelector("[data-source-provider]")?.textContent).toContain("Add-on ADDON-A")
    expect(host.querySelector('[aria-label="Play Source ADDON-A episode-1"]')).not.toBeNull()
    const warning = host.querySelector('[role="alert"]')?.textContent ?? ""
    expect(warning).toContain("add-on could not be reached for this source request")
    expect(warning).toContain("Responses from reachable add-ons remain visible")
    expect(host.textContent).not.toContain("fixture.invalid")
    expect(host.textContent).not.toContain("private")
  })

  it("keeps a Continue Watching episode and position when its saved source is unavailable", async () => {
    localStorage.setItem(
      "conduit.device-preferences.v1",
      JSON.stringify({ autoSelectSavedStreams: true }),
    )
    mocks.loadStreams.mockImplementation(async (url: string, _type: string, videoId: string) => {
      const addonId = url.includes("addon-b.") ? "addon-b" : "addon-c"
      return [stream(addonId, videoId)]
    })
    const savedProgress: WatchProgress = {
      videoId: "episode-2",
      mediaType: "series",
      mediaId: "fixture-series",
      name: "Fixture Series",
      videoTitle: "Episode Two",
      season: 1,
      episode: 2,
      positionMs: 456_000,
      durationMs: 1_800_000,
      watched: false,
      updatedAt: "2026-12-18T08:00:00.000Z",
      playbackSource: {
        addonId: "addon-a",
        sourceKey: "url:https://media.fixture.invalid/addon-a/episode-2.mp4",
        kind: "url",
      },
    }

    await render([addon("addon-b"), addon("addon-c")], {
      autoResumeOnOpen: true,
      initialVideoId: "episode-2",
      initialProgress: savedProgress,
    })

    expect(host.textContent).toContain("Saved source unavailable. Choose another source below.")
    expect(host.querySelector('[aria-label="Resume from 7:36"]')).not.toBeNull()
    expect(host.textContent).toContain("Episode Two")
    expect(host.textContent).toContain("Source ADDON-B episode-2")
    expect(host.textContent).toContain("Source ADDON-C episode-2")
    expect(host.querySelector('[aria-label="Play Source ADDON-B episode-2"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="Play Source ADDON-C episode-2"]')).not.toBeNull()
    expect(host.querySelector("video")).toBeNull()
    expect(mocks.loadStreams).toHaveBeenCalledWith(
      "https://addon-b.fixture.invalid/manifest.json",
      "series",
      "episode-2",
    )
    expect(mocks.loadStreams).toHaveBeenCalledWith(
      "https://addon-c.fixture.invalid/manifest.json",
      "series",
      "episode-2",
    )
    expect(host.textContent).not.toContain("addon-a/episode-2.mp4")
  })
})
