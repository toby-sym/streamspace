// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { InstalledAddon } from "../lib/api"
import type { CatalogItem } from "../lib/core"
import { loadCatalog } from "../lib/core"
import { ADDON_REQUEST_TIMEOUT_MS } from "../lib/async-timeout"
import { DiscoverView } from "./discover-view"

const queryFixture = vi.hoisted(() => ({
  result: {
    data: undefined as { pages: CatalogItem[] } | undefined,
    error: undefined as unknown,
    isLoading: false,
    isError: false,
    isFetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  },
  queryFn: undefined as undefined | ((context: { pageParam: number }) => Promise<unknown>),
}))

vi.mock("@tanstack/react-query", () => ({
  useInfiniteQuery: (options: {
    queryFn: (context: { pageParam: number }) => Promise<unknown>
  }) => {
    queryFixture.queryFn = options.queryFn
    return queryFixture.result
  },
}))
vi.mock("../lib/core", () => ({ loadCatalog: vi.fn() }))
vi.mock("./virtual-poster-grid", () => ({
  VirtualPosterGrid: ({
    items,
    renderItem,
  }: {
    items: CatalogItem[]
    renderItem: (item: CatalogItem) => ReactNode
  }) => items.map((item) => renderItem(item)),
}))
vi.mock("./browse-poster-menu", () => ({ BrowsePosterMenu: () => null }))
vi.mock("./poster-watch-status", () => ({ PosterWatchStatus: () => null }))

const fixtureAddon: InstalledAddon = {
  id: "fixture-addon",
  manifestId: "fixture.addon",
  manifestUrl: "https://fixture.invalid/private/manifest.json",
  position: 0,
  enabled: true,
  manifest: {
    id: "fixture.addon",
    version: "1.0.0",
    name: "Fixture Catalog",
    resources: ["catalog"],
    types: ["series"],
    catalogs: [{ id: "staff-picks", type: "series", name: "Staff picks" }],
  },
}

const fixtureItem: CatalogItem = {
  id: "quiet-orbit",
  type: "series",
  name: "The Quiet Orbit",
}

describe("Discover catalog states", () => {
  let host: HTMLDivElement
  let root: Root
  const originalWidth = window.innerWidth

  beforeEach(() => {
    queryFixture.result = {
      data: undefined,
      error: undefined,
      isLoading: false,
      isError: false,
      isFetching: false,
      isFetchingNextPage: false,
      hasNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    }
    queryFixture.queryFn = undefined
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.clearAllMocks()
    vi.mocked(loadCatalog).mockReset()
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
  })

  function render(addons: InstalledAddon[], onManageAddons = vi.fn()) {
    const onSelect = vi.fn()
    act(() => {
      root.render(
        <DiscoverView
          profileId="fixture-profile"
          addons={addons}
          selection={{ type: "series", addonId: "fixture-addon", catalogId: "staff-picks" }}
          onChange={vi.fn()}
          onSelect={onSelect}
          onManageAddons={onManageAddons}
        />,
      )
    })
    return { onSelect, onManageAddons }
  }

  it("routes an empty installation to Add-ons", () => {
    const { onManageAddons } = render([])

    expect(host.textContent).toContain("No catalogs yet")
    expect(host.textContent).toContain("enabled add-ons")
    act(() => host.querySelector<HTMLButtonElement>("button")!.click())
    expect(onManageAddons).toHaveBeenCalledOnce()
  })

  it("shows successful fixture titles with a named keyboard target", () => {
    queryFixture.result.data = { pages: [fixtureItem] }
    const { onSelect } = render([fixtureAddon])
    const poster = host.querySelector<HTMLButtonElement>(
      '[aria-label="Open The Quiet Orbit details"]',
    )!

    expect(poster.type).toBe("button")
    poster.focus()
    expect(document.activeElement).toBe(poster)
    act(() => poster.click())
    expect(onSelect).toHaveBeenCalledWith(fixtureItem)
  })

  it("distinguishes a successful empty catalog from a request failure", () => {
    queryFixture.result.data = { pages: [] }
    render([fixtureAddon])

    expect(host.textContent).toContain("No titles in this catalog")
    expect(host.textContent).toContain("The add-on responded")
    expect(host.querySelector('[role="status"]')?.textContent).toContain("No titles in this catalog")
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it.each([320, 390, 1440])(
    "gives a useful next step when the only enabled catalog is empty at %i px",
    (width) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
      queryFixture.result.data = { pages: [] }
      const onManageAddons = vi.fn()
      render([fixtureAddon], onManageAddons)

      const empty = host.querySelector<HTMLElement>('[role="status"]')
      expect(empty?.textContent).toContain("The add-on responded, but returned no titles")
      expect(empty?.textContent).toContain("only enabled catalog for Series")
      expect(empty?.textContent).toContain("enable or install another catalog")
      expect(empty?.textContent).not.toContain("Try a different")

      const manage = [...empty!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Manage add-ons",
      )
      expect(manage).toBeDefined()
      manage!.focus()
      expect(document.activeElement).toBe(manage)
      act(() => manage!.click())
      expect(onManageAddons).toHaveBeenCalledOnce()
    },
  )

  it.each([320, 1440])(
    "keeps successful catalog results visible beside an unavailable notice at %i px",
    (width) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
      queryFixture.result.data = { pages: [fixtureItem] }
      queryFixture.result.isError = true
      queryFixture.result.error = new TypeError("Failed to fetch")
      const otherAddon: InstalledAddon = {
        ...fixtureAddon,
        id: "other-addon",
        manifestId: "other.addon",
        manifest: {
          ...fixtureAddon.manifest,
          id: "other.addon",
          name: "Other Catalog",
          catalogs: [{ id: "other-picks", type: "series", name: "Other picks" }],
        },
      }

      render([fixtureAddon, otherAddon])

      expect(host.querySelector('[role="alert"]')?.textContent).toContain("Catalog unavailable")
      expect(host.querySelector('[aria-label="Open The Quiet Orbit details"]')).not.toBeNull()
      expect(host.textContent).toContain("The Quiet Orbit")
    },
  )

  it("offers safe retry guidance for an unavailable fixture catalog", () => {
    queryFixture.result.isError = true
    queryFixture.result.error = new TypeError(
      "Failed to fetch https://fixture.invalid/private/manifest.json?auth=local-only",
    )
    const { onManageAddons } = render([fixtureAddon])

    const alert = host.querySelector<HTMLElement>('[role="alert"]')
    expect(alert?.textContent).toContain("Catalog unavailable")
    expect(alert?.textContent).toContain("HTTPS")
    expect(alert?.textContent).toContain("CORS")
    expect(alert?.textContent).not.toContain("fixture.invalid")
    expect(alert?.textContent).not.toContain("local-only")

    const alertButtons = [...alert!.querySelectorAll<HTMLButtonElement>("button")]
    const retry = alertButtons.find((button) => button.textContent?.includes("Try again"))
    retry?.focus()
    expect(document.activeElement).toBe(retry)
    act(() => retry?.click())
    expect(queryFixture.result.refetch).toHaveBeenCalledOnce()

    queryFixture.result.isFetching = true
    render([fixtureAddon], onManageAddons)
    expect(retry?.getAttribute("aria-disabled")).toBe("true")
    expect(retry?.textContent).toBe("Retrying…")
    expect(document.activeElement).toBe(retry)
    act(() => retry?.click())
    expect(queryFixture.result.refetch).toHaveBeenCalledOnce()

    act(() =>
      alertButtons.find((button) => button.textContent?.includes("Manage add-ons"))?.click(),
    )
    expect(onManageAddons).toHaveBeenCalledOnce()
  })

  it("turns a hanging catalog into a retryable phone error", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 })
    queryFixture.result.isLoading = true
    const onManageAddons = vi.fn()
    vi.mocked(loadCatalog).mockReturnValue(new Promise<never>(() => {}))
    const { onSelect } = render([fixtureAddon], onManageAddons)

    expect(host.textContent).toContain("Loading catalog…")
    expect(queryFixture.queryFn).toBeDefined()
    vi.useFakeTimers()
    try {
      const request = queryFixture.queryFn!({ pageParam: 0 })
      const timedOut = expect(request).rejects.toThrow("add-on catalog timed out")
      await vi.advanceTimersByTimeAsync(ADDON_REQUEST_TIMEOUT_MS)
      await timedOut
    } finally {
      vi.useRealTimers()
    }

    queryFixture.result = {
      data: undefined,
      error: new Error("add-on catalog timed out"),
      isLoading: false,
      isError: true,
      isFetching: false,
      isFetchingNextPage: false,
      hasNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    }
    act(() =>
      root.render(
        <DiscoverView
          profileId="fixture-profile"
          addons={[fixtureAddon]}
          selection={{ type: "series", addonId: "fixture-addon", catalogId: "staff-picks" }}
          onChange={vi.fn()}
          onSelect={onSelect}
          onManageAddons={onManageAddons}
        />,
      ),
    )

    const alert = host.querySelector<HTMLElement>('[role="alert"]')
    expect(alert?.textContent).toContain("Catalog unavailable")
    expect(alert?.textContent).toContain("CORS")
    expect(alert?.textContent).toContain("choose another catalog")
    expect(alert?.textContent).not.toContain("fixture.invalid")
    const retry = alert?.querySelector<HTMLButtonElement>("button")
    retry?.focus()
    expect(document.activeElement).toBe(retry)
    act(() => retry?.click())
    expect(queryFixture.result.refetch).toHaveBeenCalledOnce()
  })

  it("keeps an alternate catalog selectable after the current one fails on a phone", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 })
    queryFixture.result.isError = true
    queryFixture.result.error = new TypeError("Failed to fetch")
    const availableAddon: InstalledAddon = {
      ...fixtureAddon,
      id: "available-addon",
      manifestId: "fixture.available",
      manifestUrl: "https://available.invalid/manifest.json",
      position: 1,
      manifest: {
        ...fixtureAddon.manifest,
        id: "fixture.available",
        name: "Available Catalog",
        catalogs: [{ id: "verified", type: "series", name: "Verified staff" }],
      },
    }
    const onChange = vi.fn()
    const onSelect = vi.fn()

    act(() => {
      root.render(
        <DiscoverView
          profileId="fixture-profile"
          addons={[fixtureAddon, availableAddon]}
          selection={{ type: "series", addonId: "fixture-addon", catalogId: "staff-picks" }}
          onChange={onChange}
          onSelect={onSelect}
        />,
      )
    })

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Catalog unavailable")
    const content = host.querySelector<HTMLSelectElement>('select[aria-label="Content"]')!
    expect([...content.options].map((option) => option.textContent)).toEqual([
      "Staff picks · Fixture Catalog",
      "Verified staff · Available Catalog",
    ])
    content.focus()
    expect(document.activeElement).toBe(content)
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!
      .set!.call(content, "available-addon:verified")
    act(() => content.dispatchEvent(new Event("change", { bubbles: true })))
    expect(onChange).toHaveBeenCalledWith({
      type: "series",
      addonId: "available-addon",
      catalogId: "verified",
    })

    const availableItem: CatalogItem = {
      id: "verified-title",
      type: "series",
      name: "Verified after outage",
    }
    queryFixture.result = {
      data: { pages: [availableItem] },
      error: undefined,
      isLoading: false,
      isError: false,
      isFetching: false,
      isFetchingNextPage: false,
      hasNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    }
    act(() =>
      root.render(
        <DiscoverView
          profileId="fixture-profile"
          addons={[fixtureAddon, availableAddon]}
          selection={{ type: "series", addonId: "available-addon", catalogId: "verified" }}
          onChange={onChange}
          onSelect={onSelect}
        />,
      ),
    )

    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.textContent).toContain("Verified staff · Available Catalog")
    const poster = host.querySelector<HTMLButtonElement>(
      '[aria-label="Open Verified after outage details"]',
    )!
    poster.focus()
    expect(document.activeElement).toBe(poster)
    act(() => poster.click())
    expect(onSelect).toHaveBeenCalledWith(availableItem)
  })

  it("does not describe an unavailable catalog as an empty installation", () => {
    queryFixture.result.isError = true
    queryFixture.result.error = new TypeError("Failed to fetch")
    render([])

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Catalog unavailable")
    expect(host.textContent).not.toContain("No catalogs yet")
  })
})
