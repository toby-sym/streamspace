// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { LibraryItem } from "../lib/api"
import { LibraryToggle } from "./library-toggle"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>(),
}))
vi.mock("../lib/api", async (original) => ({ ...(await original<object>()), api: mocks.api }))

const movie = { id: "movie-one", type: "movie" as const, name: "Fixture Movie" }

describe("LibraryToggle", () => {
  let root: Root
  let host: HTMLDivElement
  let client: QueryClient
  let savedByProfile: Record<string, LibraryItem[]>

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    savedByProfile = { profileOne: [], profileTwo: [] }
  })

  afterEach(() => {
    act(() => root.unmount())
    client.clear()
    host.remove()
    vi.resetAllMocks()
  })

  async function render() {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <LibraryToggle profileId="profileOne" item={movie} />
          <LibraryToggle profileId="profileTwo" item={movie} />
        </QueryClientProvider>,
      )
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
  }

  it("shows pending, safely reports failure, retries, and keeps saves profile-scoped", async () => {
    let rejectFirstSave: (error: Error) => void = () => undefined
    let putCount = 0
    mocks.api.mockImplementation(async (path, init = {}) => {
      const match = path.match(/^\/v1\/profiles\/([^/]+)\/library(?:\/movie\/movie-one)?$/)
      if (!match) throw new Error(`Unexpected fixture request: ${path}`)
      const profileId = match[1]
      if (init.method === "PUT") {
        putCount++
        if (putCount === 1) {
          return new Promise((_resolve, reject) => {
            rejectFirstSave = reject
          })
        }
        savedByProfile[profileId] = [{
          id: movie.id,
          type: movie.type,
          name: movie.name,
          createdAt: "2026-12-18T00:00:00.000Z",
          updatedAt: "2026-12-18T00:00:00.000Z",
        }]
        return { item: savedByProfile[profileId][0] }
      }
      if (init.method === "DELETE") {
        savedByProfile[profileId] = []
        return undefined
      }
      return { items: savedByProfile[profileId] }
    })

    await render()
    const buttons = [...host.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Add Fixture Movie to library"]',
    )]
    expect(buttons).toHaveLength(2)
    expect(buttons[0].disabled).toBe(false)

    await act(async () => {
      buttons[0].click()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(host.textContent).toContain("Adding to library…")
    expect(buttons[0].getAttribute("aria-pressed")).toBe("true")
    expect(buttons[1].getAttribute("aria-pressed")).toBe("false")

    await act(async () => {
      rejectFirstSave(new Error("private profile endpoint detail"))
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
    const alert = host.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain("Couldn't update the library.")
    expect(alert?.textContent).toContain("Try again")
    expect(alert?.textContent).not.toContain("private profile endpoint")
    expect(buttons[0].getAttribute("aria-pressed")).toBe("false")

    const retry = alert?.querySelector("button")
    await act(async () => {
      retry?.click()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.textContent).toContain("Added to library")
    expect(buttons[0].getAttribute("aria-pressed")).toBe("true")
    expect(buttons[1].getAttribute("aria-pressed")).toBe("false")
    expect(savedByProfile.profileOne).toHaveLength(1)
    expect(savedByProfile.profileTwo).toHaveLength(0)
  })
})
