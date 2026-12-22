// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LibraryView } from "./library-view"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>(),
}))
vi.mock("../lib/api", async (original) => ({ ...(await original<object>()), api: mocks.api }))
vi.mock("../lib/core", async (original) => ({
  ...(await original<object>()),
  coreValue: (action: { type?: string; items?: unknown[]; videos?: unknown[] }) => {
    if (action.type === "orderLibrary") return (action.items ?? []).map((_item, index) => index)
    if (action.type === "eligibleWatchVideos") return (action.videos ?? []).map((_video, index) => index)
    return null
  },
}))
vi.mock("./virtual-poster-grid", () => ({
  VirtualPosterGrid: ({ items, renderItem }: {
    items: unknown[]
    renderItem: (item: never) => ReactNode
  }) => <div>{items.map((item, index) => <span key={index}>{renderItem(item as never)}</span>)}</div>,
}))
vi.mock("./poster-watch-status", () => ({ PosterWatchStatus: () => null }))

describe("LibraryView", () => {
  let root: Root
  let host: HTMLDivElement
  let client: QueryClient
  const originalWidth = window.innerWidth

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mocks.api.mockResolvedValue({ items: [] })
  })

  afterEach(() => {
    act(() => root.unmount())
    client.clear()
    host.remove()
    vi.resetAllMocks()
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
  })

  async function render(children: ReactNode) {
    await act(async () => {
      root.render(<QueryClientProvider client={client}>{children}</QueryClientProvider>)
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
  }

  it.each([320, 390])("offers a useful empty-library path at %i px", async (width) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
    const onBrowse = vi.fn()
    const onManageAddons = vi.fn()
    await render(
      <LibraryView
        profileId="profile-one"
        profileName="Alex"
        addons={[]}
        onSelect={() => undefined}
        onBrowse={onBrowse}
        onManageAddons={onManageAddons}
      />,
    )

    expect(host.textContent).toContain("Saved movies and series for Alex.")
    expect(host.textContent).toContain("Nothing saved yet")
    const browse = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Browse titles",
    )
    expect(browse).toBeTruthy()
    await act(async () => browse?.click())
    expect(onBrowse).toHaveBeenCalledOnce()

    const addAddon = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Add an add-on",
    )
    expect(addAddon).toBeTruthy()
    expect(addAddon?.tabIndex).toBe(0)
    addAddon?.focus()
    expect(document.activeElement).toBe(addAddon)
    await act(async () => addAddon?.click())
    expect(onManageAddons).toHaveBeenCalledOnce()
  })

  it("keeps Jellyfin playback browse-only unless a private trial composition opts in", async () => {
    mocks.api.mockImplementation(async (path) => {
      if (path.endsWith("/jellyfin/library")) {
        return {
          state: "ready",
          items: [{ id: "jellyfin:fixture-item", type: "movie", name: "Private Fixture Movie" }],
        }
      }
      return { items: [] }
    })
    await render(
      <LibraryView
        profileId="profile-one"
        addons={[]}
        onSelect={() => undefined}
        privateJellyfinPlayback
      />,
    )
    const play = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Play"))
    expect(play).toBeTruthy()
    expect(host.textContent).toContain("Private direct MP4 playback trial")
    const video = host.querySelector<HTMLVideoElement>("video")!
    vi.spyOn(video, "load").mockImplementation(() => {})
    const playSpy = vi.spyOn(video, "play").mockResolvedValue()
    await act(async () => play?.click())
    expect(video.getAttribute("src")).toBe("/private/jellyfin/profile-one/jellyfin%3Afixture-item")
    expect(playSpy).toHaveBeenCalledOnce()
    expect(host.textContent).toContain("Playing Private Fixture Movie from this private Jellyfin trial.")
  })

  it("returns a long Library to the top when its filters change", async () => {
    const items = [
      ...Array.from({ length: 48 }, (_, index) => ({
        id: `movie-${index}`,
        type: "movie" as const,
        name: `Movie ${index}`,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      })),
      ...Array.from({ length: 4 }, (_, index) => ({
        id: `series-${index}`,
        type: "series" as const,
        name: `Series ${index}`,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      })),
    ]
    mocks.api.mockImplementation(async (path) => {
      if (path.endsWith("/library")) return { items }
      if (path.endsWith("/queue")) return { items: [] }
      if (path.includes("/progress/")) return { items: [] }
      return { items: [] }
    })
    Object.defineProperty(host, "clientHeight", { configurable: true, value: 720 })
    Object.defineProperty(host, "scrollHeight", { configurable: true, value: 8_000 })
    host.id = "app-scroll-viewport"

    await render(<LibraryView profileId="profile-one" addons={[]} onSelect={() => undefined} />)

    host.scrollTop = 4_800
    const filter = host.querySelector<HTMLSelectElement>('select[aria-label="Media type"]')!
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(filter, "series")
    await act(async () => filter.dispatchEvent(new Event("change", { bubbles: true })))

    expect(filter.value).toBe("series")
    expect(host.scrollTop).toBe(0)

    host.scrollTop = 2_400
    const sort = host.querySelector<HTMLSelectElement>('select[aria-label="Sort library"]')!
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sort, "name")
    await act(async () => sort.dispatchEvent(new Event("change", { bubbles: true })))

    expect(sort.value).toBe("name")
    expect(host.scrollTop).toBe(0)
  })

  it("keeps library failures separate from empty results and retries the failed request", async () => {
    let libraryAttempts = 0
    mocks.api.mockImplementation(async (path) => {
      if (path === "/v1/profiles/profile-one/library" && libraryAttempts++ === 0) {
        throw new Error("private profile endpoint failed")
      }
      return { items: [] }
    })
    await render(<LibraryView profileId="profile-one" addons={[]} onSelect={() => undefined} />)

    const alert = host.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain("Couldn't load this profile's library.")
    expect(alert?.textContent).not.toContain("private profile endpoint")
    expect(host.textContent).not.toContain("Nothing saved yet")

    const retry = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    )
    await act(async () => {
      retry?.click()
      await new Promise((resolve) => setTimeout(resolve, 40))
    })

    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.textContent).toContain("Nothing saved yet")
  })

  it("lets a phone user retry a failed remove from the Library actions menu", async () => {
    const savedItem = {
      id: "fixture-movie",
      type: "movie" as const,
      name: "Fixture Movie",
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    }
    let removed = false
    let deleteAttempts = 0
    let rejectFirstDelete: (error: Error) => void = () => undefined
    mocks.api.mockImplementation(async (path, init = {}) => {
      if (path.endsWith("/library") && init.method !== "DELETE") {
        return { items: removed ? [] : [savedItem] }
      }
      if (path.endsWith("/queue")) return { items: [] }
      if (path.endsWith("/progress?view=status&limit=1000")) return { items: [] }
      if (path.endsWith("/library/movie/fixture-movie") && init.method === "DELETE") {
        deleteAttempts++
        if (deleteAttempts === 1) {
          return new Promise((_resolve, reject) => {
            rejectFirstDelete = reject
          })
        }
        removed = true
        return undefined
      }
      throw new Error(`Unexpected fixture request: ${path}`)
    })
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 })
    await render(
      <LibraryView profileId="profile-one" addons={[]} onSelect={() => undefined} />,
    )

    const actions = [...host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Actions for Fixture Movie",
    )
    expect(actions).toBeTruthy()
    await act(async () => actions?.click())
    const remove = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.includes("Remove from library"),
    )
    expect(remove).toBeTruthy()
    await act(async () => remove?.click())
    expect(host.textContent).toContain("Removing from library…")
    expect(host.textContent).toContain("Fixture Movie")
    await act(async () => {
      rejectFirstDelete(new Error("private profile endpoint detail"))
      await new Promise((resolve) => setTimeout(resolve, 30))
    })

    const alert = host.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain("Couldn't update the library.")
    expect(alert?.textContent).toContain("Try again")
    expect(alert?.textContent).not.toContain("private profile endpoint")
    const retry = alert?.querySelector("button")
    await act(async () => {
      retry?.click()
      await new Promise((resolve) => setTimeout(resolve, 60))
    })

    expect(deleteAttempts).toBe(2)
    expect(host.textContent).toContain("Nothing saved yet")
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })
})
