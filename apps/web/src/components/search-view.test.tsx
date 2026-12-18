// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { InstalledAddon } from "../lib/api"
import { SearchView } from "./search-view"

const queryFixture = vi.hoisted(() => ({
  result: {
    data: undefined as
      | { results: never[]; failedSources: number; totalSources: number }
      | undefined,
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
        extra: [{ name: "search", isRequired: true }],
      },
    ],
  },
}

describe("SearchView empty states", () => {
  let host: HTMLDivElement
  let root: Root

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
    act(() => retry?.click())
    expect(queryFixture.result.refetch).toHaveBeenCalledOnce()

    manage?.focus()
    expect(document.activeElement).toBe(manage)
    act(() => manage?.click())
    expect(onManageAddons).toHaveBeenCalledOnce()
  })
})
