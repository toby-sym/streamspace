// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WatchProgress } from "../lib/api"
import { LibraryView } from "./library-view"

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string) => Promise<{ items: WatchProgress[] }>>(),
}))
vi.mock("../lib/api", async (original) => ({ ...(await original<object>()), api: mocks.api }))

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
    await render(
      <LibraryView
        profileId="profile-one"
        profileName="Alex"
        addons={[]}
        onSelect={() => undefined}
        onBrowse={onBrowse}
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
  })

  it("keeps library failures separate from empty results and retries the failed request", async () => {
    let libraryAttempts = 0
    mocks.api.mockImplementation(async (path) => {
      if (path.endsWith("/library") && libraryAttempts++ === 0) {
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
})
