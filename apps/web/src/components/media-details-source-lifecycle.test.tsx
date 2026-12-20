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
  useSavedSourceMatching: false,
  playerAutoRecoveryFailed: undefined as (() => void) | undefined,
}))

vi.mock("../lib/api", async (original) => ({
  ...(await original<object>()),
  api: mocks.api,
}))

vi.mock("../lib/core", async (original) => ({
  ...(await original<object>()),
  coreValue: (action: Record<string, unknown>) => {
    if (action.type === "supportsResource") return true
    if (action.type === "isPlayableStreamUrl") {
      if (typeof action.value !== "string") return false
      try {
        const protocol = new URL(action.value).protocol
        return protocol === "http:" || protocol === "https:"
      } catch {
        return false
      }
    }
    if (action.type === "isPlayableStream") {
      const stream = action.stream as { url?: string; infoHash?: string } | undefined
      if (stream?.url && /^https?:\/\//i.test(stream.url)) return true
      const torrentHash = Boolean(stream?.infoHash && /^[a-f\d]{40}$/i.test(stream.infoHash))
      const magnetUrl = stream?.url?.startsWith("magnet:") ?? false
      return action.p2pAvailable === true && (torrentHash || magnetUrl)
    }
    if (action.type === "selectSavedStream" && mocks.useSavedSourceMatching) {
      const source = action.source as { addonId?: string; sourceKey?: string } | null
      const candidates = action.streams as Array<{
        addonId: string
        stream: { url?: string }
      }>
      const sourceUrl = source?.sourceKey?.replace(/^url:/, "")
      const index = candidates.findIndex(
        (candidate) => candidate.addonId === source?.addonId && candidate.stream.url === sourceUrl,
      )
      return index < 0 ? null : index
    }
    if (action.type === "selectSingleStream" && mocks.useSavedSourceMatching) {
      const excluded = action.excluded as { url?: string } | null
      const candidates = action.streams as Array<{ stream: { url?: string } }>
      const index = candidates.findIndex((candidate) => candidate.stream.url !== excluded?.url)
      return index < 0 ? null : index
    }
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
vi.mock("./player", async () => {
  const { createElement } = await import("react")
  return {
    Player: ({
      url,
      autoRecoveryAttempt,
      onAutoRecoveryFailed,
    }: {
      url: string
      autoRecoveryAttempt?: boolean
      onAutoRecoveryFailed?: () => void
    }) => {
      if (autoRecoveryAttempt) mocks.playerAutoRecoveryFailed = onAutoRecoveryFailed
      return createElement("div", { "data-player-selected-source": url })
    },
  }
})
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

function progressWithSource(url: string): WatchProgress {
  return {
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
      sourceKey: `url:${url}`,
      kind: "url",
    },
  }
}

describe("MediaDetails source lifecycle", () => {
  let host: HTMLDivElement
  let root: Root
  let client: QueryClient

  beforeEach(() => {
    localStorage.clear()
    delete window.__CONDUIT_ELECTRON__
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
    mocks.useSavedSourceMatching = false
    mocks.playerAutoRecoveryFailed = undefined
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    delete window.__CONDUIT_ELECTRON__
    client.clear()
    host.remove()
    mocks.api.mockReset()
    mocks.loadMeta.mockReset()
    mocks.loadStreams.mockReset()
    mocks.openInExternalPlayer.mockReset()
    mocks.queue.set.mockReset()
    mocks.useSavedSourceMatching = false
    mocks.playerAutoRecoveryFailed = undefined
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

  function enableDesktopBridge() {
    window.__CONDUIT_ELECTRON__ = {
      invoke: vi.fn(async () => false),
      onFullscreenChange: vi.fn(() => () => undefined),
    } as unknown as NonNullable<Window["__CONDUIT_ELECTRON__"]>
  }

  it("clears a source error when a new episode is selected", async () => {
    enableDesktopBridge()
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
    enableDesktopBridge()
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
    enableDesktopBridge()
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

  it("explains direct, external, torrent, and unsupported source transports", async () => {
    mocks.loadStreams.mockResolvedValue([
      { name: "Direct fixture", url: "https://media.fixture.invalid/movie.mp4" },
      {
        name: "External fixture",
        externalUrl: "https://link.fixture.invalid/watch",
      },
      {
        name: "Torrent fixture",
        infoHash: "a".repeat(40),
      },
      { name: "Unsupported fixture", url: "file:///private/movie.mkv" },
    ])

    await render([addon("addon-a")])
    await click('[data-select-episode="episode-1"]')

    const labels = [...host.querySelectorAll<HTMLElement>("[data-source-compatibility]")]
    expect(labels.map((label) => label.dataset.sourceCompatibility)).toEqual([
      "direct-http",
      "external-link",
      "torrent-unavailable",
      "unsupported",
    ])
    expect(labels[0]?.textContent).toContain("Direct HTTP(S)")
    expect(labels[0]?.textContent).toContain("browser playback")
    expect(labels[0]?.title).toContain("CORS")
    expect(labels[1]?.textContent).toContain("not direct media")
    expect(labels[2]?.textContent).toBe("Torrent · unsupported in browser")
    expect(labels[2]?.title).toContain("Choose an HTTP(S) source")
    expect(labels[2]?.title).not.toContain("app")
    expect(labels[3]?.textContent).toBe("Unsupported transport")
    expect(host.querySelector('[aria-label="Open Direct fixture in external player"]')).toBeNull()
    expect(host.querySelector('[aria-label="Play Direct fixture"]')).not.toBeNull()
    expect(
      host.querySelector('[aria-label="Open external link for External fixture"]'),
    ).not.toBeNull()
    expect(host.querySelector('[aria-label="Play Torrent fixture"]')).toBeNull()
    expect(host.querySelector('[aria-label="Play Unsupported fixture"]')).toBeNull()
    expect(host.textContent).not.toContain("fixture.invalid")
    expect(host.textContent).not.toContain("/private/")
    expect(host.textContent).not.toContain("external player")
  })

  it("shows the add-on web-readiness hint while keeping direct browser play available", async () => {
    const url = "https://media.fixture.invalid/flagged.mp4"
    mocks.loadStreams.mockResolvedValue([
      { name: "Provider flagged fixture", url, behaviorHints: { notWebReady: true } },
    ])

    await render([addon("addon-a")])
    await click('[data-select-episode="episode-1"]')

    expect(host.querySelector('[data-source-readiness="not-web-ready"]')?.textContent).toContain(
      "Add-on marks this source as not web-ready",
    )
    const play = host.querySelector<HTMLButtonElement>(
      '[aria-label="Play Provider flagged fixture"]',
    )
    expect(play).not.toBeNull()
    await click('[aria-label="Play Provider flagged fixture"]')
    expect(
      host
        .querySelector("[data-player-selected-source]")
        ?.getAttribute("data-player-selected-source"),
    ).toBe(url)
  })

  it("passes the add-on-resolved direct media URL to the player, not the manifest URL", async () => {
    const resolvedMediaUrl =
      "https://media.fixture.invalid/resolved/episode-1.m3u8?sig=fixture-signature%2Fvalue"
    mocks.loadStreams.mockResolvedValue([
      { name: "Resolved HLS fixture", url: resolvedMediaUrl },
    ])

    await render([addon("addon-a")])
    await click('[data-select-episode="episode-1"]')
    await click('[aria-label="Play Resolved HLS fixture"]')

    expect(
      host
        .querySelector("[data-player-selected-source]")
        ?.getAttribute("data-player-selected-source"),
    ).toBe(resolvedMediaUrl)
    expect(host.textContent).not.toContain("manifest.json")
    expect(mocks.loadStreams).toHaveBeenCalledWith(
      "https://addon-a.fixture.invalid/manifest.json",
      "series",
      "episode-1",
    )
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

  it("does not auto-start another source when a saved signed URL has expired", async () => {
    localStorage.setItem(
      "conduit.device-preferences.v1",
      JSON.stringify({ autoSelectSavedStreams: true }),
    )
    mocks.useSavedSourceMatching = true
    const expiredUrl = "https://media.fixture.invalid/episode-2.mp4?token=fixture-expired"
    mocks.loadStreams.mockImplementation(async (url: string, _type: string, videoId: string) =>
      url.includes("addon-a.")
        ? [{ name: "Saved signed source", url: expiredUrl }]
        : [
            {
              ...stream("addon-b", videoId),
              name: "Alternate source",
              addonId: "addon-b",
            },
          ],
    )
    await render([addon("addon-a"), addon("addon-b")], {
      autoResumeOnOpen: true,
      initialVideoId: "episode-2",
      initialProgress: progressWithSource(expiredUrl),
    })

    expect(
      host
        .querySelector("[data-player-selected-source]")
        ?.getAttribute("data-player-selected-source"),
    ).toBe(expiredUrl)
    expect(mocks.playerAutoRecoveryFailed).toBeTypeOf("function")

    await act(async () => mocks.playerAutoRecoveryFailed?.())
    await settle()

    expect(host.querySelector("[data-player-selected-source]")).toBeNull()
    expect(host.textContent).toContain("Choose another source below.")
    expect(host.querySelector('[aria-label="Play Alternate source"]')).not.toBeNull()
    expect(host.textContent).toContain("Resume from 7:36")
    expect(host.textContent).not.toContain("fixture-expired")
    expect(host.textContent).not.toContain("media.fixture.invalid")
  })

  it("still waits for another add-on without auto-starting its source after saved-source expiry", async () => {
    localStorage.setItem(
      "conduit.device-preferences.v1",
      JSON.stringify({ autoSelectSavedStreams: true }),
    )
    mocks.useSavedSourceMatching = true
    const expiredUrl = "https://media.fixture.invalid/episode-2.mp4?token=fixture-expired"
    let resolveAlternate!: (streams: Stream[]) => void
    mocks.loadStreams.mockImplementation(async (url: string, _type: string, _videoId: string) => {
      if (url.includes("addon-a.")) return [{ name: "Saved signed source", url: expiredUrl }]
      return new Promise((resolve) => {
        resolveAlternate = resolve
      })
    })

    await render([addon("addon-a"), addon("addon-b")], {
      autoResumeOnOpen: true,
      initialVideoId: "episode-2",
      initialProgress: progressWithSource(expiredUrl),
    })
    expect(
      host
        .querySelector("[data-player-selected-source]")
        ?.getAttribute("data-player-selected-source"),
    ).toBe(expiredUrl)
    expect(resolveAlternate).toBeTypeOf("function")

    await act(async () => mocks.playerAutoRecoveryFailed?.())
    expect(host.querySelector("[data-player-selected-source]")).toBeNull()

    await act(async () =>
      resolveAlternate([
        { ...stream("addon-b", "episode-2"), addonId: "addon-b", name: "Alternate source" },
      ]),
    )
    await settle()

    expect(host.querySelector("[data-player-selected-source]")).toBeNull()
    expect(host.textContent).toContain("Choose another source below.")
    expect(host.querySelector('[aria-label="Play Alternate source"]')).not.toBeNull()
    expect(host.textContent).toContain("Resume from 7:36")
    expect(host.textContent).not.toContain("fixture-expired")
    expect(host.textContent).not.toContain("media.fixture.invalid")
  })
})
