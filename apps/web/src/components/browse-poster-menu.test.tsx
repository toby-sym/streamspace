// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BrowsePosterMenu } from "./browse-poster-menu"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>(),
}))
vi.mock("../lib/api", async (original) => ({ ...(await original<object>()), api: mocks.api }))
vi.mock("../lib/use-queue", () => ({ useQueueControls: () => ({ items: [], set: vi.fn() }) }))
vi.mock("../lib/queue", async (original) => ({
  ...(await original<object>()),
  queueItemFor: () => undefined,
}))
vi.mock("./queue", () => ({ queueMenuActions: () => [] }))
vi.mock("./poster-watch-status", () => ({ usePosterProgress: () => [] }))

describe("BrowsePosterMenu library action", () => {
  let root: Root
  let host: HTMLDivElement
  let client: QueryClient
  let attempts: number

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    attempts = 0
    mocks.api.mockImplementation(async (path, init = {}) => {
      if (path.endsWith("/library") && !init.method) return { items: [] }
      if (path.endsWith("/library/movie/fixture-movie") && init.method === "PUT") {
        attempts++
        if (attempts === 1) throw new Error("private manifest endpoint")
        return { item: { id: "fixture-movie", type: "movie", name: "Fixture Movie" } }
      }
      throw new Error(`Unexpected fixture request: ${path}`)
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    client.clear()
    host.remove()
    vi.resetAllMocks()
  })

  it("shows a touch-accessible recovery after Home’s add action fails", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 })
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <BrowsePosterMenu
            profileId="profile-one"
            item={{ id: "fixture-movie", type: "movie", name: "Fixture Movie" }}
            addons={[]}
            onSelect={() => undefined}
          />
        </QueryClientProvider>,
      )
      await new Promise((resolve) => setTimeout(resolve, 30))
    })

    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Fixture Movie"]',
    )
    await act(async () => trigger?.click())
    const add = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.includes("Add to library"),
    )
    await act(async () => {
      add?.click()
      await new Promise((resolve) => setTimeout(resolve, 30))
    })

    const alert = host.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain("Couldn't update the library.")
    expect(alert?.textContent).toContain("Try again")
    expect(alert?.textContent).not.toContain("private manifest endpoint")
    const retry = alert?.querySelector("button")
    await act(async () => {
      retry?.click()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    expect(attempts).toBe(2)
    expect(host.textContent).toContain("Added to library")
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })
})
