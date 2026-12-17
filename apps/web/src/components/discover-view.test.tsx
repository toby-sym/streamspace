// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { InstalledAddon } from "../lib/api"
import type { CatalogItem } from "../lib/core"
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
}))

vi.mock("@tanstack/react-query", () => ({
  useInfiniteQuery: () => queryFixture.result,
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
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.clearAllMocks()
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
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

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
    act(() => alertButtons.find((button) => button.textContent?.includes("Try again"))?.click())
    expect(queryFixture.result.refetch).toHaveBeenCalledOnce()
    act(() =>
      alertButtons.find((button) => button.textContent?.includes("Manage add-ons"))?.click(),
    )
    expect(onManageAddons).toHaveBeenCalledOnce()
  })

  it("does not describe an unavailable catalog as an empty installation", () => {
    queryFixture.result.isError = true
    queryFixture.result.error = new TypeError("Failed to fetch")
    render([])

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Catalog unavailable")
    expect(host.textContent).not.toContain("No catalogs yet")
  })
})
