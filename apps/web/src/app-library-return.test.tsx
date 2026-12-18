// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { expect, it, vi } from "vitest"
import { App } from "./app"

const appMocks = vi.hoisted(() => ({ api: vi.fn() }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true

vi.mock("./lib/auth", () => ({
  API_URL: "http://streamspace.test",
  DESKTOP_SESSION_TOKEN: undefined,
  authClient: {
    useSession: () => ({
      data: { user: { id: "account-one", email: "viewer@example.test" } },
      isPending: false,
    }),
  },
}))

vi.mock("./lib/api", async (original) => ({
  ...(await original<object>()),
  api: appMocks.api,
}))

vi.mock("./lib/core", async (original) => ({
  ...(await original<object>()),
  coreValue: (action: {
    type?: string
    items?: unknown[]
    catalogs?: Array<{ title: string }>
    videos?: unknown[]
  }) => {
    if (action.type === "orderLibrary") return (action.items ?? []).map((_item, index) => index)
    if (action.type === "arrangeHomeRows") {
      return (action.catalogs ?? []).map((catalog) => ({
        ...catalog,
        defaultTitle: catalog.title,
        enabled: true,
      }))
    }
    if (action.type === "eligibleWatchVideos") {
      return (action.videos ?? []).map((_video, index) => index)
    }
    if (action.type === "posterWatchState") return "unwatched"
    return null
  },
  loadCatalog: vi.fn(async () => []),
  loadMeta: vi.fn(async (_url: string, type: string, id: string) => ({
    id,
    type,
    name: `Title ${id}`,
    videos: [],
  })),
  loadStreams: vi.fn(async () => []),
}))

vi.mock("./components/virtual-poster-grid", () => ({
  VirtualPosterGrid: ({
    items,
    renderItem,
  }: {
    items: unknown[]
    renderItem: (item: never) => ReactNode
  }) => (
    <div data-testid="library-grid">
      {items.map((item, index) => (
        <div key={index}>{renderItem(item as never)}</div>
      ))}
    </div>
  ),
}))

const libraryItems = [
  ...Array.from({ length: 60 }, (_, index) => ({
    id: `series-${index}`,
    type: "series" as const,
    name: `Series ${index}`,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: `2026-12-${String((index % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
  })),
  ...Array.from({ length: 24 }, (_, index) => ({
    id: `movie-${index}`,
    type: "movie" as const,
    name: `Movie ${index}`,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  })),
]

it.each([320, 1280])(
  "preserves Library filter, scroll, and keyboard focus after title Back at %i px",
  async (width) => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
    localStorage.clear()
    window.history.replaceState({}, "", "/")
    appMocks.api.mockImplementation(async (path: string) => {
      if (path === "/v1/bootstrap") {
        return {
          households: [
            {
              id: "household-one",
              profiles: [{ id: "profile-one", name: "Alex", isKids: false }],
            },
          ],
        }
      }
      if (path.endsWith("/addons")) return { addons: [] }
      if (path.endsWith("/library")) return { items: libraryItems }
      if (path.includes("/progress/")) return { items: [] }
      if (path.endsWith("/queue")) return { items: [] }
      return { items: [] }
    })

    const host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 40))

    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <App />
          </QueryClientProvider>,
        ),
      )
      await act(settle)
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-section="library"]')?.click()
      })
      await act(settle)

      const viewport = host.querySelector<HTMLDivElement>("#app-scroll-viewport")!
      Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 720 })
      Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 4_800 })
      const filter = host.querySelector<HTMLSelectElement>('select[aria-label="Media type"]')!
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(filter, "series")
      await act(async () => filter.dispatchEvent(new Event("change", { bubbles: true })))
      await act(settle)
      expect(filter.value).toBe("series")
      expect(host.querySelector('[aria-label="View Movie 0"]')).toBeNull()

      viewport.scrollTop = 1_240
      const title = host.querySelector<HTMLButtonElement>('[aria-label="View Series 0"]')!
      title.focus()
      expect(document.activeElement).toBe(title)
      await act(async () => title.click())
      await act(settle)

      const dialog = host.querySelector<HTMLElement>('[role="dialog"][aria-label="Series 0 details"]')
      expect(dialog).not.toBeNull()
      expect(dialog?.contains(document.activeElement)).toBe(true)
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Back")
      expect(viewport.scrollTop).toBe(1_240)

      await act(async () => {
        window.history.back()
        await new Promise((resolve) => setTimeout(resolve, 40))
      })

      expect(host.querySelector('[role="dialog"][aria-label="Series 0 details"]')).toBeNull()
      expect(host.querySelector<HTMLSelectElement>('select[aria-label="Media type"]')?.value).toBe(
        "series",
      )
      expect(viewport.scrollTop).toBe(1_240)
      expect(document.activeElement).toBe(title)
      expect(host.querySelector('[aria-label="View Movie 0"]')).toBeNull()
    } finally {
      await act(async () => root.unmount())
      client.clear()
      host.remove()
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
      window.history.replaceState({}, "", "/")
      localStorage.clear()
      vi.resetAllMocks()
    }
  },
)
