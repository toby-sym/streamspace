// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { expect, it, vi } from "vitest"
import { App } from "./app"
import { loadCatalog, loadMeta, type CatalogItem } from "./lib/core"
import { readStreamspaceNavigation, writeStreamspaceNavigation } from "./lib/browser-navigation"

const coreMocks = vi.hoisted(() => ({ loadStreams: vi.fn() }))
const appMocks = vi.hoisted(() => ({ api: vi.fn() }))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("./lib/auth", () => ({
  API_URL: "http://localhost",
  DESKTOP_SESSION_TOKEN: undefined,
  authClient: {
    useSession: () => ({
      data: { user: { id: "user", email: "viewer@example.test" } },
      isPending: false,
    }),
  },
}))

vi.mock("./lib/api", async () => ({
  ...(await vi.importActual<typeof import("./lib/api")>("./lib/api")),
  api: appMocks.api,
}))

vi.mock("./components/virtual-vertical-list", () => ({
  VirtualVerticalList: <T,>({ items, renderItem }: {
    items: T[]
    renderItem: (item: T) => ReactNode
  }) => <div>{items.map((item, index) => <div key={index}>{renderItem(item)}</div>)}</div>,
}))

vi.mock("./components/virtual-poster-grid", () => ({
  VirtualPosterGrid: ({ items, renderItem }: {
    items: unknown[]
    renderItem: (item: never) => ReactNode
  }) => <div>{items.map((item, index) => <div key={index}>{renderItem(item as never)}</div>)}</div>,
}))

async function defaultAppApi(path: string) {
  if (path === "/v1/bootstrap")
    return {
      households: [
        {
          id: "household",
          profiles: [
            { id: "profile", name: "Viewer", isKids: false },
            { id: "profile-two", name: "Movie Night", isKids: false },
          ],
        },
      ],
    }
  if (path.endsWith("/addons"))
    return {
      addons: [
        {
          id: "catalog",
          enabled: true,
          manifestUrl: "https://catalog.example/manifest.json",
          manifest: {
            id: "catalog",
            name: "Catalog",
            resources: ["catalog", "meta", { name: "stream", types: ["movie"] }],
            types: ["series", "movie"],
            catalogs: [
              { id: "search", type: "series", extra: [{ name: "search", isRequired: true }] },
              {
                id: "movie-search",
                type: "movie",
                extra: [{ name: "search", isRequired: true }],
              },
            ],
          },
        },
      ],
    }
  if (path.includes("/progress/")) return { item: null }
  return { items: [] }
}

appMocks.api.mockImplementation(defaultAppApi)

vi.mock("./lib/core", async () => {
  const actual = await vi.importActual<typeof import("./lib/core")>("./lib/core")
  return {
    ...actual,
    coreValue: (action: { type?: string; items?: unknown[] }) => {
      if (action.type === "orderLibrary") return (action.items ?? []).map((_item, index) => index)
      return actual.coreValue(action)
    },
    loadCatalog: vi.fn(async (url, type, _id, extras) => {
      if (url.includes("slow")) throw new TypeError("Failed to fetch")
      if (type === "movie") {
        return extras?.[0]?.value === "retry fixture"
          ? [{ id: "retry-film", type: "movie", name: "Retry Fixture Movie" }]
          : []
      }
      return [
        {
          id: extras?.[0]?.value === "Example Actor" ? "related-show" : "show",
          type: "series",
          name: extras?.[0]?.value === "Example Actor" ? "Actor's other show" : "Original show",
        },
      ]
    }),
    loadMeta: vi.fn(async (_url, type, id) => ({
      id,
      type,
      name: id === "retry-film" ? "Retry Fixture Movie" : "Original show",
      ...(id === "show" ? { cast: ["Example Actor"] } : {}),
      videos: [],
    })),
    loadStreams: coreMocks.loadStreams,
  }
})

it.each([320, 390])(
  "guides first-run Home and Library to add-on installation at %i px",
  async (width) => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
    localStorage.clear()
    window.history.replaceState({}, "", "/")
    const previousImplementation = appMocks.api.getMockImplementation()
    appMocks.api.mockImplementation(async (path: string) => {
      if (path === "/v1/bootstrap") {
        return {
          households: [
            {
              id: "first-household",
              profiles: [{ id: "first-profile", name: "New viewer", isKids: false }],
            },
          ],
        }
      }
      if (path.endsWith("/addons")) return { addons: [] }
      return { items: [] }
    })
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const settle = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30))
      })

    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <App />
          </QueryClientProvider>,
        ),
      )
      await settle()

      expect(container.textContent).toContain("Set up your first add-on")
      expect(container.querySelector('[role="status"]')?.textContent).toContain(
        "Set up your first add-on",
      )
      const addAddon = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Add an add-on",
      )
      expect(addAddon).toBeDefined()
      addAddon!.focus()
      expect(document.activeElement).toBe(addAddon)

      await act(async () => addAddon!.click())
      await settle()
      expect(container.textContent).toContain("Install from manifest")
      expect(container.querySelector('input[name="manifestUrl"]')).not.toBeNull()

      const libraryNav = container.querySelector<HTMLButtonElement>('[data-section="library"]')
      expect(libraryNav).toBeDefined()
      libraryNav!.focus()
      expect(document.activeElement).toBe(libraryNav)
      await act(async () => libraryNav!.click())
      await settle()
      expect(container.textContent).toContain("Nothing saved yet")

      const libraryAddAddon = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Add an add-on",
      )
      expect(libraryAddAddon).toBeDefined()
      libraryAddAddon!.focus()
      expect(document.activeElement).toBe(libraryAddAddon)
      await act(async () => libraryAddAddon!.click())
      await settle()
      expect(container.textContent).toContain("Install from manifest")
    } finally {
      await act(async () => root.unmount())
      client.clear()
      container.remove()
      appMocks.api.mockImplementation(previousImplementation ?? defaultAppApi)
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
      window.history.replaceState({}, "", "/")
      localStorage.clear()
    }
  },
)

it.each([320, 390, 1280])(
  "returns from add-on setup to the originating Home, Discover, or Search view at %i px",
  async (width) => {
    const originalWidth = window.innerWidth
    const previousImplementation = appMocks.api.getMockImplementation()
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
    localStorage.clear()
    window.history.replaceState({}, "", "/")
    appMocks.api.mockImplementation(async (path: string) => {
      if (path === "/v1/bootstrap") {
        return {
          households: [
            {
              id: "empty-household",
              profiles: [{ id: "empty-profile", name: "Viewer", isKids: false }],
            },
          ],
        }
      }
      if (path.endsWith("/addons")) return { addons: [] }
      return { items: [] }
    })

    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const settle = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 35))
      })
    const clickButton = async (button: HTMLButtonElement | null | undefined) => {
      expect(button).toBeDefined()
      await act(async () => button!.click())
      await settle()
    }
    const backButton = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
        button.textContent?.includes("Back to "),
      )

    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <App />
          </QueryClientProvider>,
        ),
      )
      await settle()

      const firstRunAction = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Add an add-on",
      )
      await clickButton(firstRunAction)
      expect(backButton()?.textContent).toContain("Back to Home")
      backButton()!.focus()
      expect(document.activeElement).toBe(backButton())
      await clickButton(backButton())
      expect(container.textContent).toContain("Set up your first add-on")

      await clickButton(container.querySelector<HTMLButtonElement>('[data-section="discover"]'))
      expect(container.textContent).toContain("No catalogs yet")
      const discoverManage = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Manage add-ons",
      )
      await clickButton(discoverManage)
      expect(backButton()?.textContent).toContain("Back to Streaming")
      await clickButton(backButton())
      expect(container.textContent).toContain("No catalogs yet")

      const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          searchInput,
          "quiet orbit",
        )
        searchInput.dispatchEvent(new Event("input", { bubbles: true }))
        await new Promise((resolve) => setTimeout(resolve, 380))
      })
      await settle()
      expect(container.textContent).toContain("No searchable add-ons")
      const searchManage = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Manage add-ons",
      )
      await clickButton(searchManage)
      expect(backButton()?.textContent).toContain("Back to Search")
      await clickButton(backButton())
      expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe(
        "quiet orbit",
      )
      expect(container.textContent).toContain('Results for “quiet orbit”')
      expect(container.textContent).toContain("No searchable add-ons")
    } finally {
      await act(async () => root.unmount())
      client.clear()
      container.remove()
      appMocks.api.mockImplementation(previousImplementation ?? defaultAppApi)
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
      window.history.replaceState({}, "", "/")
      localStorage.clear()
    }
  },
)

it.each([320, 1440])(
  "keeps a successful Home shelf beside a failed catalog notice at %i px",
  async (width) => {
    const originalWidth = window.innerWidth
    const previousApiImplementation = appMocks.api.getMockImplementation()
    const previousCatalogImplementation = vi.mocked(loadCatalog).getMockImplementation()
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
    localStorage.clear()
    window.history.replaceState({}, "", "/")

    const readyAddon = {
      id: "ready-addon",
      manifestId: "ready.addon",
      manifestUrl: "https://ready.fixture.invalid/manifest.json",
      position: 0,
      enabled: true,
      manifest: {
        id: "ready.addon",
        version: "1",
        name: "Ready Add-on",
        resources: ["catalog"],
        types: ["series"],
        catalogs: [{ id: "staff-picks", type: "series", name: "Staff picks" }],
      },
    }
    const failedAddon = {
      id: "failed-addon",
      manifestId: "failed.addon",
      manifestUrl: "https://failed.fixture.invalid/private/manifest.json?auth=local-only",
      position: 1,
      enabled: true,
      manifest: {
        ...readyAddon.manifest,
        id: "failed.addon",
        name: "Unavailable Add-on",
        catalogs: [{ id: "new-releases", type: "series", name: "New releases" }],
      },
    }
    appMocks.api.mockImplementation(async (path: string) => {
      if (path === "/v1/bootstrap") {
        return {
          households: [{ id: "household", profiles: [{ id: "profile", name: "Viewer", isKids: false }] }],
        }
      }
      if (path.endsWith("/addons")) return { addons: [readyAddon, failedAddon] }
      if (path.includes("/progress/") || path.endsWith("/library")) return { items: [] }
      return { items: [] }
    })
    vi.mocked(loadCatalog).mockImplementation(async (url) => {
      if (url.includes("failed.fixture.invalid")) {
        throw new TypeError("Failed to fetch https://failed.fixture.invalid/private?auth=local-only")
      }
      return [{ id: "available-title", type: "series", name: "Available title" }] satisfies CatalogItem[]
    })

    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <App />
          </QueryClientProvider>,
        ),
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 70))
      })

      expect(container.querySelector('[role="status"]')?.textContent).toContain(
        "1 catalog request couldn't load.",
      )
      expect(container.textContent).toContain("Available title")
      expect(container.textContent).not.toContain("failed.fixture.invalid")
      expect(container.textContent).not.toContain("local-only")
    } finally {
      await act(async () => root.unmount())
      client.clear()
      container.remove()
      appMocks.api.mockImplementation(previousApiImplementation ?? defaultAppApi)
      vi.mocked(loadCatalog).mockImplementation(previousCatalogImplementation ?? (async () => []))
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
      window.history.replaceState({}, "", "/")
      localStorage.clear()
    }
  },
)

it("shows actor results immediately after opening a title from search and clicking its cast", async () => {
  localStorage.clear()
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
  const click = async (label: string) => {
    const button = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === label,
    )
    expect(button, label).toBeDefined()
    await act(async () => button!.click())
    await settle()
  }
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <App />
        </QueryClientProvider>,
      ),
    )
    await settle()
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "Original show",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 400))
    })
    await settle()
    const viewport = container.querySelector<HTMLDivElement>("#app-scroll-viewport")!
    viewport.scrollTop = 1200
    await click("Original show")
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("Example Actor")
    await click("Example Actor")
    expect(input.value).toBe("Example Actor")
    expect(container.textContent).toContain("Actor's other show")
    expect(container.querySelector('[aria-label="Original show details"]')).toBeNull()
    expect(viewport.scrollTop).toBe(0)
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
    localStorage.clear()
  }
})

it("carries a saved movie into the active profile Library and removes it with recoverable focus", async () => {
  const originalWidth = window.innerWidth
  const previousApiImplementation = appMocks.api.getMockImplementation()
  const previousCatalogImplementation = vi.mocked(loadCatalog).getMockImplementation()
  const previousMetaImplementation = vi.mocked(loadMeta).getMockImplementation()
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 })
  localStorage.clear()
  window.history.replaceState({}, "", "/")

  const movie = { id: "library-fixture", type: "movie" as const, name: "Library Fixture Movie" }
  const savedItem = {
    ...movie,
    createdAt: "2026-12-18T00:00:00.000Z",
    updatedAt: "2026-12-18T00:00:00.000Z",
  }
  const savedByProfile: Record<string, typeof savedItem[]> = {
    profile: [],
    "profile-two": [],
  }
  const addon = {
    id: "fixture-catalog",
    manifestId: "fixture-catalog",
    manifestUrl: "https://fixture.invalid/manifest.json",
    position: 0,
    enabled: true,
    manifest: {
      id: "fixture-catalog",
      version: "1",
      name: "Fixture Catalog",
      resources: ["catalog", "meta"],
      types: ["movie"],
      catalogs: [{
        id: "movies",
        type: "movie",
        name: "Movies",
        extra: [{ name: "search", isRequired: true }],
      }],
    },
  }
  let saveAttempts = 0
  let removeAttempts = 0
  let rejectFirstSave: ((error: Error) => void) | undefined
  let rejectFirstRemove: ((error: Error) => void) | undefined
  appMocks.api.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path === "/v1/bootstrap") {
      return {
        households: [{
          id: "fixture-household",
          profiles: [
            { id: "profile", name: "Viewer", isKids: false },
            { id: "profile-two", name: "Second profile", isKids: false },
          ],
        }],
      }
    }
    const addonsMatch = path.match(/^\/v1\/profiles\/([^/]+)\/addons$/)
    if (addonsMatch) return { addons: [addon] }
    const libraryMatch = path.match(/^\/v1\/profiles\/([^/]+)\/library$/)
    if (libraryMatch) {
      return { items: savedByProfile[libraryMatch[1]!] ?? [] }
    }
    const mutationMatch = path.match(/^\/v1\/profiles\/([^/]+)\/library\/movie\/library-fixture$/)
    if (mutationMatch && init.method === "PUT") {
      saveAttempts++
      if (saveAttempts === 1) {
        return new Promise((_resolve, reject) => { rejectFirstSave = reject })
      }
      savedByProfile[mutationMatch[1]!] = [savedItem]
      return { item: savedItem }
    }
    if (mutationMatch && init.method === "DELETE") {
      removeAttempts++
      if (removeAttempts === 1) {
        return new Promise((_resolve, reject) => { rejectFirstRemove = reject })
      }
      savedByProfile[mutationMatch[1]!] = []
      return undefined
    }
    if (path.includes("/progress?view=status")) return { items: [] }
    if (path.includes("/progress/")) return { item: null }
    if (path.endsWith("/queue")) return { items: [] }
    return { items: [] }
  })
  vi.mocked(loadCatalog).mockImplementation(async (_url, type) =>
    type === "movie" ? [movie] : [],
  )
  vi.mocked(loadMeta).mockImplementation(async (_url, _type, id) => ({
    ...movie,
    id,
    videos: [],
  }))

  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const settle = (delay = 40) => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, delay))
  })
  const click = async (element: HTMLElement) => {
    await act(async () => element.click())
    await settle()
  }

  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><App /></QueryClientProvider>,
    ))
    await settle()
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        "library fixture",
      )
      search.dispatchEvent(new Event("input", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 400))
    })
    await settle()
    const result = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === movie.name,
    )
    expect(result).toBeDefined()
    await click(result!)

    const add = container.querySelector<HTMLButtonElement>(
      `[aria-label="Add ${movie.name} to library"]`,
    )
    expect(add).toBeDefined()
    await act(async () => add!.click())
    await settle()
    expect(container.textContent).toContain("Adding to library…")
    rejectFirstSave?.(new Error("private profile endpoint detail"))
    await settle()
    const saveAlert = container.querySelector('[role="alert"]')
    expect(saveAlert?.textContent).toContain("Couldn't update the library.")
    expect(saveAlert?.textContent).not.toContain("private profile endpoint")
    await click(saveAlert!.querySelector("button")!)
    expect(saveAttempts).toBe(2)
    expect(savedByProfile.profile).toHaveLength(1)
    expect(container.textContent).toContain("Added to library")

    const detailsBack = container.querySelector<HTMLButtonElement>(
      '[role="dialog"] button[aria-label="Back"]',
    )
    expect(detailsBack).toBeDefined()
    await click(detailsBack!)
    await click(container.querySelector<HTMLButtonElement>('[data-section="library"]')!)
    expect(container.textContent).toContain(movie.name)
    const profileTrigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="Switch profile, current profile Viewer"]',
    )!
    await click(profileTrigger)
    const secondProfile = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((button) => button.textContent?.includes("Second profile"))!
    await click(secondProfile)
    expect(container.textContent).toContain("Nothing saved yet")
    expect(savedByProfile["profile-two"]).toHaveLength(0)

    await click(container.querySelector<HTMLButtonElement>(
      '[aria-label="Switch profile, current profile Second profile"]',
    )!)
    const viewerProfile = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((button) => button.textContent?.includes("Viewer"))!
    await click(viewerProfile)
    await settle(150)
    expect(container.textContent).toContain(movie.name)

    const filter = container.querySelector<HTMLSelectElement>('select[aria-label="Media type"]')!
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(filter, "movie")
    await act(async () => filter.dispatchEvent(new Event("change", { bubbles: true })))
    expect(filter.value).toBe("movie")
    const actions = container.querySelector<HTMLButtonElement>(
      `[aria-label="Actions for ${movie.name}"]`,
    )!
    await click(actions)
    const remove = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((button) => button.textContent?.includes("Remove from library"))!
    remove.focus()
    await act(async () => remove.click())
    await settle()
    expect(container.textContent).toContain("Removing from library…")
    expect(document.activeElement).toBe(actions)
    rejectFirstRemove?.(new Error("private profile endpoint detail"))
    await settle()
    const removeAlert = container.querySelector('[role="alert"]')
    expect(removeAlert?.textContent).toContain("Try again")
    expect(removeAlert?.textContent).not.toContain("private profile endpoint")
    expect(filter.value).toBe("movie")
    expect(document.activeElement).toBe(actions)
    await click(removeAlert!.querySelector("button")!)
    expect(removeAttempts).toBe(2)
    expect(savedByProfile.profile).toHaveLength(0)
    expect(container.textContent).toContain("Nothing saved yet")
    expect(filter.value).toBe("movie")
    expect(document.activeElement).toBe(filter)
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
    appMocks.api.mockImplementation(previousApiImplementation ?? defaultAppApi)
    vi.mocked(loadCatalog).mockImplementation(previousCatalogImplementation ?? (async () => []))
    vi.mocked(loadMeta).mockImplementation(previousMetaImplementation ?? (async (_url, type, id) => ({
      id,
      type,
      name: id === "retry-film" ? "Retry Fixture Movie" : "Original show",
      videos: [],
    })))
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
    window.history.replaceState({}, "", "/")
    localStorage.clear()
  }
})

it.each([320, 390])(
  "recovers partial Search and unwinds title navigation with keyboard focus at %i px",
  async (width) => {
    const originalWidth = window.innerWidth
    const previousApiImplementation = appMocks.api.getMockImplementation()
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
    localStorage.clear()
    window.history.replaceState({}, "", "/")
    appMocks.api.mockImplementation(async (path: string) => {
      if (path.endsWith("/addons"))
        return {
          addons: [
            {
              id: "ready-addon",
              enabled: true,
              manifestUrl: "https://ready.fixture.invalid/manifest.json",
              manifest: {
                id: "ready.fixture",
                name: "Ready Fixture",
                resources: ["catalog"],
                types: ["series"],
                catalogs: [
                  {
                    id: "ready-search",
                    type: "series",
                    name: "Ready series",
                    extra: [{ name: "search", isRequired: true }],
                  },
                ],
              },
            },
            {
              id: "slow-addon",
              enabled: true,
              manifestUrl: "https://slow.fixture.invalid/manifest.json",
              manifest: {
                id: "slow.fixture",
                name: "Slow Fixture",
                resources: ["catalog"],
                types: ["series"],
                catalogs: [
                  {
                    id: "slow-search",
                    type: "series",
                    name: "Slow series",
                    extra: [{ name: "search", isRequired: true }],
                  },
                ],
              },
            },
          ],
        }
      return defaultAppApi(path)
    })
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const settle = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30))
      })
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <App />
          </QueryClientProvider>,
        ),
      )
      await settle()
      const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          "Original show",
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
        await new Promise((resolve) => setTimeout(resolve, 400))
      })
      await settle()
      expect(container.textContent).toContain("Ready Fixture · Ready series")
      const partialStatus = container.querySelector<HTMLElement>(
        '[role="status"][aria-live="polite"]',
      )
      expect(partialStatus?.textContent).toContain("1 source unavailable")

      const retry = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Retry search for Original show"]',
      )!
      retry.focus()
      expect(document.activeElement).toBe(retry)
      await act(async () => retry.click())
      await settle()
      expect(retry.textContent).toBe("Retry search")
      expect(document.activeElement).toBe(retry)

      const result = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Original show",
      )
      expect(result).toBeDefined()
      result!.focus()
      await act(async () => result!.click())
      await settle()

      const dialog = container.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!
      const backButton = dialog.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!
      expect(document.activeElement).toBe(backButton)
      expect(readStreamspaceNavigation().title?.item.id).toBe("show")

      await act(async () => {
        backButton.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Tab",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        )
      })
      expect(dialog.contains(document.activeElement)).toBe(true)
      expect(document.activeElement).not.toBe(backButton)

      await act(async () => {
        window.history.back()
        await new Promise((resolve) => setTimeout(resolve, 30))
      })
      expect(container.querySelector('[role="dialog"][aria-modal="true"]')).toBeNull()
      expect(input.value).toBe("Original show")
      expect(document.activeElement).toBe(result)
      expect(readStreamspaceNavigation().title).toBeUndefined()

      await act(async () => {
        window.history.back()
        await new Promise((resolve) => setTimeout(resolve, 30))
      })
      expect(input.value).toBe("")
      expect(container.textContent).not.toContain("Results for “Original show”")
    } finally {
      await act(async () => root.unmount())
      client.clear()
      container.remove()
      appMocks.api.mockImplementation(previousApiImplementation ?? defaultAppApi)
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
      window.history.replaceState({}, "", "/")
      localStorage.clear()
    }
  },
)

it("closes an open title and clears its navigation state when switching profiles", async () => {
  localStorage.clear()
  window.history.replaceState({}, "", "/")
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
  const click = async (selector: string) => {
    const button = container.querySelector<HTMLButtonElement>(selector)
    expect(button, selector).toBeTruthy()
    await act(async () => button!.click())
    await settle()
  }

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <App />
        </QueryClientProvider>,
      ),
    )
    await settle()
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "Original show",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 400))
    })
    await settle()
    const result = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Original show",
    )
    expect(result).toBeDefined()
    await act(async () => result!.click())
    await settle()
    expect(readStreamspaceNavigation().title?.item.id).toBe("show")

    await click('[aria-label="Switch profile, current profile Viewer"]')
    const nextProfile = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (button) => button.textContent?.includes("Movie Night"),
    )
    expect(nextProfile).toBeDefined()
    await act(async () => nextProfile!.click())
    await settle()

    expect(
      container.querySelector('[role="dialog"][aria-label="Original show details"]'),
    ).toBeNull()
    expect(
      container.querySelector('[aria-label="Switch profile, current profile Movie Night"]'),
    ).not.toBeNull()
    expect(readStreamspaceNavigation().title).toBeUndefined()
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
    window.history.replaceState({}, "", "/")
    localStorage.clear()
  }
})

it("keeps navigation usable and profile data isolated during a pending add-on retry", async () => {
  localStorage.clear()
  window.history.replaceState({}, "", "/")
  const previousImplementation = appMocks.api.getMockImplementation()
  let profileOneAddonRequests = 0
  let resolveProfileOneRetry: ((value: unknown) => void) | undefined
  const profileOneAddon = {
    id: "profile-one-addon",
    manifestId: "profile-one-addon",
    manifestUrl: "https://fixture.invalid/manifest.json",
    position: 0,
    enabled: true,
    manifest: {
      id: "profile-one-addon",
      version: "1",
      name: "Profile One Add-on",
      resources: [],
      types: [],
      catalogs: [],
    },
  }
  appMocks.api.mockImplementation(async (path: string) => {
    if (path === "/v1/bootstrap") {
      return {
        households: [
          {
            id: "household",
            profiles: [
              { id: "profile", name: "Viewer", isKids: false },
              { id: "profile-two", name: "Movie Night", isKids: false },
            ],
          },
        ],
      }
    }
    if (path === "/v1/profiles/profile/addons") {
      profileOneAddonRequests += 1
      if (profileOneAddonRequests === 1) throw new Error("Temporary add-on request failure")
      return new Promise((resolve) => {
        resolveProfileOneRetry = resolve
      })
    }
    if (path === "/v1/profiles/profile-two/addons") return { addons: [] }
    if (path.includes("/progress/")) return { items: [] }
    return { items: [] }
  })

  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30))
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
      container.querySelector<HTMLButtonElement>('[data-section="addons"]')?.click()
    })
    await act(settle)

    expect(container.textContent).toContain("Couldn’t load this profile’s add-ons")
    const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.includes("Retry"),
    )
    expect(retry).toBeDefined()
    await act(async () => retry?.click())
    await act(settle)
    expect(profileOneAddonRequests).toBe(2)
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Loading installed add-ons…",
    )
    const pendingSync = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.includes("Loading…"),
    )
    expect(pendingSync?.disabled).toBe(true)

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[aria-label="Switch profile, current profile Viewer"]')
        ?.click()
    })
    const movieNight = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (option) => option.textContent?.includes("Movie Night"),
    )
    expect(movieNight).toBeDefined()
    await act(async () => movieNight?.click())
    await act(settle)

    expect(
      container.querySelector('[aria-label="Switch profile, current profile Movie Night"]'),
    ).not.toBeNull()
    expect(container.textContent).toContain("No add-ons installed for Movie Night.")
    expect(container.textContent).not.toContain("Couldn’t load this profile’s add-ons")
    expect(container.querySelector('nav[aria-label="Main navigation"]')).not.toBeNull()

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-section="library"]')?.click()
    })
    await act(settle)
    expect(container.querySelector('[data-section="library"]')?.getAttribute("aria-current")).toBe(
      "page",
    )
    expect(container.textContent).toContain("Nothing saved yet")

    await act(async () => {
      resolveProfileOneRetry?.({ addons: [profileOneAddon] })
      await settle()
    })
    expect(container.textContent).not.toContain("Profile One Add-on")
    expect(container.querySelector('[data-section="library"]')?.getAttribute("aria-current")).toBe(
      "page",
    )
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
    appMocks.api.mockImplementation(previousImplementation ?? defaultAppApi)
    window.history.replaceState({}, "", "/")
    localStorage.clear()
  }
})

it("switches Home resume, search, and sources to the selected profile while old requests settle", async () => {
  localStorage.clear()
  window.history.replaceState({}, "", "/")
  const previousApiImplementation = appMocks.api.getMockImplementation()
  const previousCatalogImplementation = vi.mocked(loadCatalog).getMockImplementation()
  const previousStreamsImplementation = coreMocks.loadStreams.getMockImplementation()
  let resolveProfileOneSearch: ((items: Array<{ id: string; type: string; name: string }>) => void) | undefined
  let resolveProfileOneStreams: ((streams: Array<{ name: string; url: string }>) => void) | undefined
  let resolveProfileOneProgress: ((value: { items: typeof profileOneProgress[] }) => void) | undefined

  const profileOneAddon = {
    id: "profile-one-addon",
    manifestId: "profile-one-addon",
    manifestUrl: "https://profile-one.fixture.invalid/manifest.json",
    position: 0,
    enabled: true,
    manifest: {
      id: "profile-one-addon",
      version: "1",
      name: "Profile One Add-on",
      resources: ["catalog", "meta", { name: "stream", types: ["movie"] }],
      types: ["movie"],
      catalogs: [
        { id: "search", type: "movie", extra: [{ name: "search", isRequired: true }] },
      ],
    },
  }
  const profileTwoAddon = {
    ...profileOneAddon,
    id: "profile-two-addon",
    manifestId: "profile-two-addon",
    manifestUrl: "https://profile-two.fixture.invalid/manifest.json",
    manifest: {
      ...profileOneAddon.manifest,
      id: "profile-two-addon",
      name: "Profile Two Add-on",
    },
  }
  const progressFor = (positionMs: number, updatedAt: string) => ({
    videoId: "shared-title",
    mediaType: "movie",
    mediaId: "shared-title",
    name: "Shared Title",
    positionMs,
    durationMs: 120_000,
    watched: false,
    updatedAt,
  })
  const profileOneProgress = progressFor(90_000, "2026-07-02T00:00:00Z")
  const profileTwoProgress = progressFor(15_000, "2026-07-01T00:00:00Z")

  appMocks.api.mockImplementation(async (path: string) => {
    if (path === "/v1/bootstrap") {
      return {
        households: [
          {
            id: "household",
            profiles: [
              { id: "profile", name: "Viewer", isKids: false },
              { id: "profile-two", name: "Movie Night", isKids: false },
            ],
          },
        ],
      }
    }
    if (path === "/v1/profiles/profile/addons") return { addons: [profileOneAddon] }
    if (path === "/v1/profiles/profile-two/addons") return { addons: [profileTwoAddon] }
    const progressMatch = path.match(/^\/v1\/profiles\/([^/]+)\/progress/)
    if (progressMatch) {
      if (
        progressMatch[1] === "profile" &&
        path.includes("view=status") &&
        !path.includes("offset=")
      ) {
        return new Promise((resolve) => {
          resolveProfileOneProgress = resolve
        })
      }
      return { items: [progressMatch[1] === "profile" ? profileOneProgress : profileTwoProgress] }
    }
    return { items: [] }
  })
  vi.mocked(loadCatalog).mockImplementation(async (url, type, _id, extras) => {
    if (extras?.some((extra) => extra.name === "search")) {
      if (url.includes("profile-one")) {
        return new Promise((resolve) => {
          resolveProfileOneSearch = resolve
        })
      }
      return [{ id: "profile-two-result", type, name: "Profile Two Search Result" }]
    }
    return []
  })
  coreMocks.loadStreams.mockImplementation(async (url: string) => {
    if (url.includes("profile-one")) {
      return new Promise((resolve) => {
        resolveProfileOneStreams = resolve
      })
    }
    return [{ name: "Profile Two Source", url: "https://fixture.invalid/profile-two.mp4" }]
  })

  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 40))
  const switchProfile = async (currentName: string, nextName: string) => {
    await act(async () => {
      container.querySelector<HTMLButtonElement>(
        `[aria-label="Switch profile, current profile ${currentName}"]`,
      )?.click()
    })
    const profileOption = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((option) => option.textContent?.includes(nextName))
    expect(profileOption).toBeDefined()
    await act(async () => profileOption?.click())
    await act(settle)
  }
  const enterSearch = async (value: string) => {
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 400))
    })
    await act(settle)
  }

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <App />
        </QueryClientProvider>,
      ),
    )
    await act(settle)
    const resume = container.querySelector<HTMLButtonElement>(
      '[aria-label="Resume Shared Title"]',
    )
    expect(resume).toBeDefined()
    await act(async () => resume?.click())
    await act(settle)
    expect(resolveProfileOneStreams).toBeDefined()
    expect(resolveProfileOneProgress).toBeDefined()
    expect(container.querySelector('[aria-label="Resume from 1:30"]')).not.toBeNull()

    await switchProfile("Viewer", "Movie Night")

    expect(
      container.querySelector('[aria-label="Switch profile, current profile Movie Night"]'),
    ).not.toBeNull()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('[aria-label="Resume Shared Title"]')).toBeDefined()
    expect(container.textContent).not.toContain("Profile One Add-on")

    const profileTwoResume = container.querySelector<HTMLButtonElement>(
      '[aria-label="Resume Shared Title"]',
    )
    await act(async () => profileTwoResume?.click())
    await act(settle)
    expect(container.querySelector('[aria-label="Resume from 0:15"]')).not.toBeNull()
    expect(container.textContent).toContain("Profile Two Source")

    await act(async () => {
      resolveProfileOneStreams?.([
        { name: "Profile One Source", url: "https://fixture.invalid/profile-one.mp4" },
      ])
      resolveProfileOneProgress?.({ items: [profileOneProgress] })
      await settle()
    })
    expect(container.textContent).not.toContain("Profile One Source")
    expect(container.textContent).toContain("Profile Two Source")
    expect(container.querySelector('[aria-label="Resume from 0:15"]')).not.toBeNull()

    await switchProfile("Movie Night", "Viewer")
    await enterSearch("profile needle")
    expect(resolveProfileOneSearch).toBeDefined()
    await switchProfile("Viewer", "Movie Night")
    await enterSearch("profile needle")
    expect(container.textContent).toContain("Profile Two Search Result")
    await act(async () => {
      resolveProfileOneSearch?.([
        { id: "profile-one-result", type: "movie", name: "Profile One Search Result" },
      ])
      await settle()
    })
    expect(container.textContent).toContain("Profile Two Search Result")
    expect(container.textContent).not.toContain("Profile One Search Result")
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
    appMocks.api.mockImplementation(previousApiImplementation ?? defaultAppApi)
    vi.mocked(loadCatalog).mockImplementation(previousCatalogImplementation!)
    coreMocks.loadStreams.mockImplementation(previousStreamsImplementation!)
    window.history.replaceState({}, "", "/")
    localStorage.clear()
  }
})

it("restores the current search and title after a page reload", async () => {
  localStorage.clear()
  window.history.replaceState({}, "", "/")
  writeStreamspaceNavigation({ view: { section: "home", searchInput: "Original show" } })
  writeStreamspaceNavigation({
    title: { item: { id: "show", type: "series", name: "Original show" } },
  })
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <App />
        </QueryClientProvider>,
      ),
    )
    await settle()
    expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe(
      "Original show",
    )
    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
      "Original show details",
    )
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Back")
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
    window.history.replaceState({}, "", "/")
    localStorage.clear()
  }
})

it("retries an unavailable add-on source and hands the recovered local stream to video", async () => {
  localStorage.clear()
  window.history.replaceState({}, "", "/")
  const playerPlay = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, "textTracks", "get").mockReturnValue(
    Object.assign([], {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as TextTrackList,
  )
  coreMocks.loadStreams
    .mockReset()
    .mockRejectedValueOnce(new Error("Fixture source temporarily unavailable"))
    .mockResolvedValueOnce([
      {
        name: "Local fixture source",
        description: "Synthetic local source",
        url: "http://127.0.0.1:3000/fixture/sample.mp4",
      },
    ])
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <App />
        </QueryClientProvider>,
      ),
    )
    await settle()
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "retry fixture",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 400))
    })
    await settle()
    const result = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Retry Fixture Movie",
    )
    expect(result).toBeDefined()
    await act(async () => result!.click())
    await settle()

    const tryAgain = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Try again",
    )
    expect(tryAgain).toBeDefined()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("could be reached")
    expect(coreMocks.loadStreams).toHaveBeenCalledTimes(1)

    await act(async () => tryAgain!.click())
    await settle()
    expect(coreMocks.loadStreams).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain("Local fixture source")
    expect(container.textContent).toContain("Synthetic local source")
    const playSource = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Play Local fixture source"]',
    )
    expect(playSource).not.toBeNull()
    await act(async () => playSource?.click())
    await settle()
    expect(container.querySelector<HTMLVideoElement>("video")?.getAttribute("src")).toBe(
      "http://127.0.0.1:3000/fixture/sample.mp4",
    )
    const playButton = container.querySelector<HTMLButtonElement>('button[aria-label="Play"]')
    expect(playButton).not.toBeNull()
    await act(async () => playButton?.click())
    expect(playerPlay).toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
    vi.restoreAllMocks()
    window.history.replaceState({}, "", "/")
    localStorage.clear()
  }
})

it.each([320, 390])(
  "returns from a synthetic episode source to the same Search result at %i px",
  async (width) => {
    const originalWidth = window.innerWidth
    const previousApiImplementation = appMocks.api.getMockImplementation()
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
    localStorage.clear()
    window.history.replaceState({}, "", "/")

    const journeyAddon = {
      id: "journey-addon",
      manifestId: "journey-addon.fixture",
      manifestUrl: "https://journey-addon.fixture.invalid/manifest.json",
      position: 0,
      enabled: true,
      manifest: {
        id: "journey-addon.fixture",
        version: "1.0.0",
        name: "Synthetic Journey Add-on",
        resources: ["catalog", "meta", { name: "stream", types: ["series"] }],
        types: ["series"],
        catalogs: [
          {
            id: "search",
            type: "series",
            name: "Synthetic titles",
            extra: [{ name: "search", isRequired: true }],
          },
        ],
      },
    }
    const sourceUrl = "http://localhost:3000/__fixture__/synthetic-media-not-served.mp4"
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined)
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined)
    vi.spyOn(HTMLMediaElement.prototype, "textTracks", "get").mockReturnValue(
      Object.assign([], {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as TextTrackList,
    )
    vi.mocked(loadMeta).mockResolvedValueOnce({
      id: "show",
      type: "series",
      name: "Original show",
      videos: [
        {
          id: "fixture-season-1-episode-1",
          title: "The first synthetic episode",
          season: 1,
          episode: 1,
          available: true,
        },
      ],
    })
    coreMocks.loadStreams
      .mockReset()
      .mockResolvedValueOnce([
        {
          name: "Synthetic local source",
          description: "Synthetic source choice only; no media decode is verified.",
          url: sourceUrl,
        },
      ])
    appMocks.api.mockImplementation(async (path: string) => {
      if (path.endsWith("/addons")) return { addons: [journeyAddon] }
      return defaultAppApi(path)
    })

    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const settle = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30))
      })

    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <App />
          </QueryClientProvider>,
        ),
      )
      await settle()

      const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          "synthetic journey",
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
        await new Promise((resolve) => setTimeout(resolve, 400))
      })
      await settle()
      expect(container.textContent).toContain('Results for “synthetic journey”')

      const result = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Original show",
      )
      expect(result).toBeDefined()
      result!.focus()
      await act(async () => result!.click())
      await settle()

      const dialog = container.querySelector<HTMLElement>(
        '[role="dialog"][aria-label="Original show details"]',
      )!
      const episode = dialog.querySelector<HTMLButtonElement>(
        'button[data-video-id="fixture-season-1-episode-1"]',
      )
      expect(episode).not.toBeNull()
      episode!.focus()
      await act(async () => episode!.click())
      await settle()

      expect(dialog.querySelector("#episode-title")?.textContent).toBe(
        "The first synthetic episode",
      )
      expect(container.textContent).toContain("Synthetic local source")
      const playSource = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label="Play Synthetic local source"]',
      )
      expect(playSource).not.toBeNull()
      await act(async () => playSource!.click())
      await settle()

      expect(container.querySelector<HTMLVideoElement>("video")?.getAttribute("src")).toBe(
        sourceUrl,
      )
      const backToDetails = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Back to details"]',
      )
      expect(backToDetails).not.toBeNull()
      await act(async () => backToDetails!.click())
      await settle()
      expect(dialog.querySelector('[aria-label="Play Synthetic local source"]')).not.toBeNull()

      const backToSearch = dialog.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!
      await act(async () => backToSearch.click())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30))
      })
      expect(container.querySelector('[role="dialog"]')).toBeNull()
      expect(input.value).toBe("synthetic journey")
      expect(document.activeElement).toBe(result)
      expect(readStreamspaceNavigation().title).toBeUndefined()
      expect(readStreamspaceNavigation().view?.searchInput).toBe("synthetic journey")
    } finally {
      await act(async () => root.unmount())
      client.clear()
      container.remove()
      appMocks.api.mockImplementation(previousApiImplementation ?? defaultAppApi)
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
      coreMocks.loadStreams.mockReset()
      vi.restoreAllMocks()
      window.history.replaceState({}, "", "/")
      localStorage.clear()
    }
  },
)
