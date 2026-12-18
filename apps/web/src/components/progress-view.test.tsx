// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { InstalledAddon, WatchProgress } from "../lib/api"
import type { MetaItem } from "../lib/core"
import { ContinueWatching, ContinueWatchingView, ViewingHistoryView } from "./progress-view"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string) => Promise<{ items: WatchProgress[]; nextOffset?: number | null }>>(),
  loadMeta: vi.fn<(url: string, type: string, id: string) => Promise<MetaItem>>(),
}))
vi.mock("../lib/api", async (original) => ({ ...(await original<object>()), api: mocks.api }))
vi.mock("../lib/core", async (original) => ({
  ...(await original<object>()),
  loadMeta: mocks.loadMeta,
}))
// The behavior under test is list resolution; virtualization is tested separately.
vi.mock("./virtual-poster-grid", () => ({
  VirtualPosterGrid: ({
    items,
    renderItem,
  }: {
    items: unknown[]
    renderItem: (item: unknown) => ReactNode
  }) => items.map(renderItem),
}))

const addons: InstalledAddon[] = [
  {
    id: "addon",
    manifestId: "addon",
    position: 0,
    manifestUrl: "https://addon.example/manifest.json",
    enabled: true,
    manifest: {
      id: "addon",
      version: "1",
      name: "Addon",
      resources: ["meta"],
      types: ["series"],
      catalogs: [],
    },
  },
]
const finale = { id: "finale", season: 1, episode: 2 }
function progress(id: string, watched = true): WatchProgress {
  return {
    videoId: "finale",
    mediaType: "series",
    mediaId: id,
    name: id,
    season: 1,
    episode: 2,
    positionMs: 60_000,
    durationMs: 60_000,
    watched,
    updatedAt: "2026-10-01T12:00:00Z",
  }
}

describe("Continue Watching lists", () => {
  let root: Root
  let element: HTMLDivElement
  let client: QueryClient
  beforeEach(() => {
    element = document.createElement("div")
    document.body.append(element)
    root = createRoot(element)
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mocks.api.mockResolvedValue({ items: [] })
  })
  afterEach(() => {
    act(() => root.unmount())
    client.clear()
    element.remove()
    vi.resetAllMocks()
  })
  async function render(children: ReactNode) {
    await act(async () => {
      root.render(<QueryClientProvider client={client}>{children}</QueryClientProvider>)
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  }

  it("hides completed titles, keeps uncertain metadata, and restores a hidden show after refresh", async () => {
    const items = [
      progress("finished"),
      progress("missing"),
      progress("upcoming"),
      { ...progress("movie"), mediaType: "movie" },
    ]
    mocks.loadMeta.mockImplementation(async (_url, _type, id) => {
      if (id === "missing") throw new Error("Offline")
      return {
        id,
        type: "series",
        name: id,
        videos:
          id === "upcoming"
            ? [
                finale,
                { id: "future", season: 2, episode: 1, available: false, released: "2099-01-01" },
              ]
            : [finale],
      }
    })
    await render(
      <ContinueWatching
        items={items}
        addons={addons}
        profileId="profile"
        onSelect={() => {}}
        onSeeMore={() => {}}
      />,
    )
    expect(element.querySelector('[aria-label="View finished, caught up"]')).toBeNull()
    expect(element.textContent).not.toContain("finished")
    expect(element.textContent).not.toContain("movie")
    expect(element.textContent).toContain("missing")
    expect(element.textContent).toContain("upcoming")
    await act(async () => {
      client.setQueryData(["meta", "series", "finished", ["addon"]], {
        id: "finished",
        type: "series",
        name: "finished",
        videos: [finale, { id: "new", season: 2, episode: 1 }],
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(element.querySelector('[aria-label="Play the next episode of finished"]')).not.toBeNull()
  })

  it("keeps the resume action obvious and uses the existing progress selection", async () => {
    const item = { ...progress("orbit", false), positionMs: 30_000, durationMs: 120_000 }
    mocks.loadMeta.mockResolvedValue({
      id: "orbit",
      type: "series",
      name: "orbit",
      videos: [finale],
    })
    const onSelect = vi.fn()

    await render(
      <ContinueWatching
        items={[item]}
        addons={addons}
        profileId="profile"
        onSelect={onSelect}
        onSeeMore={() => {}}
      />,
    )

    const resume = element.querySelector<HTMLButtonElement>('[aria-label="Resume orbit"]')
    expect(resume).not.toBeNull()
    expect(resume?.querySelector("[data-resume-indicator]")).not.toBeNull()
    expect(resume?.closest("article")?.className).toContain("w-[min(88vw,24rem)]")

    await act(async () => resume?.click())
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: "orbit", type: "series" }),
      "finale",
      item,
      "resume",
    )
  })

  it("fills the full page from later candidates and opens the next episode", async () => {
    const movies = Array.from({ length: 50 }, (_, index) => ({
      ...progress(`movie-${index}`),
      mediaType: "movie",
    }))
    const series = progress("older-show")
    mocks.api.mockImplementation(async (path) => {
      if (path.includes("view=continue"))
        return path.includes("offset=50")
          ? { items: [series], nextOffset: null }
          : { items: movies, nextOffset: 50 }
      return { items: [] }
    })
    mocks.loadMeta.mockResolvedValue({
      id: series.mediaId,
      type: "series",
      name: series.name,
      videos: [finale, { id: "next", season: 2, episode: 1 }],
    })
    const onSelect = vi.fn()
    await render(<ContinueWatchingView profileId="profile" addons={addons} onSelect={onSelect} />)
    expect(element.textContent).toContain("older-show")
    expect(element.textContent).not.toContain("movie-0")
    expect(mocks.api).toHaveBeenCalledWith(expect.stringContaining("offset=50"))
    await act(async () =>
      element.querySelector<HTMLButtonElement>('[aria-label="View older-show"]')!.click(),
    )
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: "older-show" }),
      "next",
      series,
      "resume",
    )
  })

  it("shows a profile-scoped history empty state with a browse action", async () => {
    const onBrowse = vi.fn()
    await render(
      <ViewingHistoryView
        profileId="profile-two"
        profileName="Movie Night"
        onBrowse={onBrowse}
        onSelect={() => undefined}
      />,
    )

    expect(mocks.api).toHaveBeenCalledWith(
      "/v1/profiles/profile-two/progress?view=history&limit=50&offset=0",
    )
    expect(element.textContent).toContain("in Movie Night's profile")
    expect(element.textContent).toContain("No viewing history yet")
    await act(async () => element.querySelector<HTMLButtonElement>("button")?.click())
    expect(onBrowse).toHaveBeenCalledOnce()
  })

  it("recovers from a history load failure without exposing the server error", async () => {
    let attempts = 0
    mocks.api.mockImplementation(async (path) => {
      if (path.includes("view=history") && attempts++ === 0) throw new Error("private route detail")
      return { items: [] }
    })
    await render(<ViewingHistoryView profileId="profile" onSelect={() => undefined} />)

    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't load viewing history for this profile.",
    )
    expect(element.textContent).not.toContain("private route detail")
    const retry = [...element.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    )
    await act(async () => {
      retry?.click()
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    expect(element.querySelector('[role="alert"]')).toBeNull()
    expect(element.textContent).toContain("No viewing history yet")
  })

  it("searches older history when a media filter has no recent matches", async () => {
    let resolveRecentPage: (page: { items: WatchProgress[] }) => void = () => undefined
    const olderMovie: WatchProgress = {
      ...progress("older-film", false),
      mediaType: "movie",
      videoId: "older-film",
    }
    mocks.api.mockImplementation(async (path) => {
      if (path.includes("offset=0")) {
        return new Promise((resolve) => {
          resolveRecentPage = resolve
        })
      }
      return { items: [olderMovie] }
    })
    await render(<ViewingHistoryView profileId="profile" onSelect={() => undefined} />)

    const filter = element.querySelector<HTMLSelectElement>('select[aria-label="Media type"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(filter, "movie")
      filter.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await act(async () => {
      resolveRecentPage({
        items: Array.from({ length: 50 }, (_, index) => ({
          ...progress(`recent-series-${index}`),
          mediaType: "series" as const,
          videoId: `episode-${index}`,
        })),
      })
      await new Promise((resolve) => setTimeout(resolve, 30))
    })

    expect(element.textContent).toContain("No matches in recent history")
    expect(element.textContent).toContain("Load older history to check for movies.")
    const searchOlder = [...element.querySelectorAll("button")].find(
      (button) => button.textContent === "Search older history",
    )
    expect(searchOlder).toBeTruthy()
    await act(async () => {
      searchOlder?.click()
      await new Promise((resolve) => setTimeout(resolve, 40))
    })

    expect(element.textContent).toContain("older-film")
    expect(element.textContent).not.toContain("No matches in recent history")
    expect(mocks.api).toHaveBeenCalledWith(expect.stringContaining("offset=50"))
  })

  it("opens a history entry with its saved profile progress", async () => {
    const entry = { ...progress("history-show", false), positionMs: 24_000 }
    mocks.api.mockImplementation(async (path) =>
      path.includes("view=history") ? { items: [entry] } : { items: [] },
    )
    const onSelect = vi.fn()
    await render(<ViewingHistoryView profileId="profile-two" onSelect={onSelect} />)

    await act(async () =>
      element.querySelector<HTMLButtonElement>('[aria-label="View history-show"]')?.click(),
    )
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: "history-show", type: "series" }),
      "finale",
      entry,
      "resume",
    )
    expect(mocks.api).toHaveBeenCalledWith(
      "/v1/profiles/profile-two/progress?view=history&limit=50&offset=0",
    )
  })

  it("distinguishes a Continue Watching error from an empty profile and retries", async () => {
    let attempts = 0
    mocks.api.mockImplementation(async (path) => {
      if (path.includes("view=continue") && attempts++ === 0) throw new Error("offline")
      return { items: [] }
    })
    await render(
      <ContinueWatchingView profileId="profile" addons={addons} onSelect={() => undefined} />,
    )

    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't load this profile's Continue Watching list.",
    )
    expect(element.textContent).not.toContain("Nothing to continue watching yet")
    const retry = [...element.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    )
    await act(async () => {
      retry?.click()
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    expect(element.querySelector('[role="alert"]')).toBeNull()
    expect(element.textContent).toContain("Nothing to continue watching yet")
  })
})
