// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { InstalledAddon } from "../lib/api"
import type { SearchResponse } from "../lib/search"
import { SearchView } from "./search-view"

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

const queryFixture = vi.hoisted(() => ({
  result: {
    data: undefined as SearchResponse | undefined,
    error: undefined as unknown,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  },
}))

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => queryFixture.result,
}))
vi.mock("./browse-poster-menu", () => ({ BrowsePosterMenu: () => null }))
vi.mock("./poster-watch-status", () => ({ PosterWatchStatus: () => null }))

const searchableAddon: InstalledAddon = {
  id: "fixture-addon",
  manifestId: "fixture.addon",
  manifestUrl: "https://fixture.invalid/private/manifest.json",
  position: 0,
  enabled: true,
  manifest: {
    id: "fixture.addon",
    version: "1",
    name: "Fixture Search",
    resources: ["catalog"],
    types: ["movie"],
    catalogs: [
      {
        id: "search",
        type: "movie",
        name: "Movie Search",
        extra: [{ name: "search", isRequired: true }],
      },
    ],
  },
}

describe("SearchView empty states", () => {
  let host: HTMLDivElement
  let root: Root
  const originalWidth = window.innerWidth

  beforeEach(() => {
    queryFixture.result = {
      data: undefined,
      error: undefined,
      isFetching: false,
      isError: false,
      refetch: vi.fn(),
    }
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
  })

  it("offers a keyboard-focusable route to add-on management when nothing can be searched", () => {
    const onManageAddons = vi.fn()

    act(() => {
      root.render(
        <SearchView
          profileId="fixture-profile"
          addons={[]}
          query="quiet orbit"
          onSelect={vi.fn()}
          onManageAddons={onManageAddons}
        />,
      )
    })

    const action = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Manage add-ons"),
    )

    expect(host.textContent).toContain("No searchable add-ons")
    expect(host.textContent).not.toContain("Searching your add-ons…")
    expect(action?.type).toBe("button")
    expect(action?.tabIndex).toBe(0)
    action?.focus()
    expect(document.activeElement).toBe(action)

    act(() => action?.click())
    expect(onManageAddons).toHaveBeenCalledOnce()
  })

  it("prompts for a query without starting a search when the input is blank", () => {
    act(() => {
      root.render(
        <SearchView
          profileId="fixture-profile"
          addons={[searchableAddon]}
          query=""
          onSelect={vi.fn()}
        />,
      )
    })

    expect(host.textContent).toContain("Enter a title to search")
    expect(host.textContent).not.toContain("Searching your add-ons…")
    expect(queryFixture.result.refetch).not.toHaveBeenCalled()
  })

  it("offers retry and add-on management when all search providers fail", () => {
    const onManageAddons = vi.fn()
    queryFixture.result.data = { results: [], failedSources: 1, totalSources: 1 }

    act(() => {
      root.render(
        <SearchView
          profileId="fixture-profile"
          addons={[searchableAddon]}
          query="quiet orbit"
          onSelect={vi.fn()}
          onManageAddons={onManageAddons}
        />,
      )
    })

    const buttons = [...host.querySelectorAll<HTMLButtonElement>("button")]
    const retry = buttons.find((button) => button.textContent?.includes("Try again"))
    const manage = buttons.find((button) => button.textContent?.includes("Manage add-ons"))

    expect(host.textContent).toContain("1 source could not be reached")
    expect(retry?.disabled).toBe(false)
    retry?.focus()
    expect(document.activeElement).toBe(retry)
    act(() => retry?.click())
    expect(queryFixture.result.refetch).toHaveBeenCalledOnce()

    queryFixture.result.isFetching = true
    act(() =>
      root.render(
        <SearchView
          profileId="fixture-profile"
          addons={[searchableAddon]}
          query="quiet orbit"
          onSelect={vi.fn()}
          onManageAddons={onManageAddons}
        />,
      ),
    )
    expect(retry?.getAttribute("aria-disabled")).toBe("true")
    expect(retry?.textContent).toBe("Retrying…")
    expect(document.activeElement).toBe(retry)
    act(() => retry?.click())
    expect(queryFixture.result.refetch).toHaveBeenCalledOnce()

    manage?.focus()
    expect(document.activeElement).toBe(manage)
    act(() => manage?.click())
    expect(onManageAddons).toHaveBeenCalledOnce()
  })

  it.each([320, 390])(
    "keeps partial results, catalog context, retry, and title navigation usable at %i px",
    (width) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
      const result = {
        id: "quiet-orbit",
        type: "movie",
        name: "The Quiet Orbit",
        sources: [
          {
            addonId: "fixture-addon",
            addonName: "Fixture Search",
            catalogId: "search",
            catalogName: "Movie Search",
            type: "movie",
          },
          {
            addonId: "fixture-addon",
            addonName: "Fixture Search",
            catalogId: "alternate-search",
            catalogName: "Alternate Search",
            type: "movie",
          },
        ],
      }
      queryFixture.result.data = { results: [result], failedSources: 1, totalSources: 3 }
      const readyAddon: InstalledAddon = {
        ...searchableAddon,
        manifest: {
          ...searchableAddon.manifest,
          catalogs: [
            ...searchableAddon.manifest.catalogs,
            {
              id: "alternate-search",
              type: "movie",
              name: "Alternate Search",
              extra: [{ name: "search", isRequired: true }],
            },
          ],
        },
      }
      const slowAddon: InstalledAddon = {
        ...searchableAddon,
        id: "slow-addon",
        manifestId: "fixture.slow",
        manifestUrl: "https://slow.invalid/manifest.json",
        position: 1,
        manifest: {
          ...searchableAddon.manifest,
          id: "fixture.slow",
          name: "Slow Search",
          catalogs: [
            {
              id: "slow-search",
              type: "movie",
              name: "Slow movies",
              extra: [{ name: "search", isRequired: true }],
            },
          ],
        },
      }
      const onSelect = vi.fn()
      const onManageAddons = vi.fn()

      act(() => {
        root.render(
          <SearchView
            profileId="fixture-profile"
            addons={[readyAddon, slowAddon]}
            query="quiet orbit"
            onSelect={onSelect}
            onManageAddons={onManageAddons}
          />,
        )
      })

      const status = host.querySelector<HTMLElement>('[role="status"][aria-live="polite"]')
      expect(status?.textContent).toContain("1 source unavailable")
      expect(status?.textContent).toContain("showing results from reachable add-ons")
      expect(status?.parentElement?.className).toContain("flex-wrap")
      expect(host.textContent).toContain("Fixture Search · Movie Search")
      expect(host.textContent).toContain("Also found in Fixture Search · Alternate Search")

      const retry = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Retry search for quiet orbit"]',
      )
      expect(retry?.type).toBe("button")
      expect(retry?.tabIndex).toBe(0)
      retry?.focus()
      expect(document.activeElement).toBe(retry)
      act(() => retry?.click())
      expect(queryFixture.result.refetch).toHaveBeenCalledOnce()
      expect(document.activeElement).toBe(retry)

      queryFixture.result.isFetching = true
      act(() =>
        root.render(
          <SearchView
            profileId="fixture-profile"
            addons={[readyAddon, slowAddon]}
            query="quiet orbit"
            onSelect={onSelect}
            onManageAddons={onManageAddons}
          />,
        ),
      )
      expect(retry?.getAttribute("aria-disabled")).toBe("true")
      expect(retry?.textContent).toBe("Retrying…")
      expect(document.activeElement).toBe(retry)
      act(() => retry?.click())
      expect(queryFixture.result.refetch).toHaveBeenCalledOnce()

      const poster = host.querySelector<HTMLButtonElement>(
        '[aria-label="Open The Quiet Orbit details"]',
      )
      expect(poster?.type).toBe("button")
      poster?.focus()
      expect(document.activeElement).toBe(poster)
      act(() => poster?.click())
      expect(onSelect).toHaveBeenCalledWith(result)
      expect(onManageAddons).not.toHaveBeenCalled()
    },
  )
})
