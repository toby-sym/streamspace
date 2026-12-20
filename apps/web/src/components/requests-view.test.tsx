// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../lib/api"
import { RequestsView } from "./requests-view"

const mocks = vi.hoisted(() => ({ api: vi.fn() }))
vi.mock("../lib/api", async (original) => ({ ...(await original<object>()), api: mocks.api }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function ready(title: string, requestStatus: "approved" | "not-requested" = "not-requested", submissionMode?: "mock") {
  return { state: "ready" as const, items: [{ id: 1, type: "movie" as const, title, availability: "available" as const, requestStatus }], hasMore: false, submissionMode }
}

describe("RequestsView", () => {
  let host: HTMLDivElement
  let root: Root
  let client: QueryClient

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mocks.api.mockReset()
  })

  afterEach(() => {
    act(() => root.unmount())
    client.clear()
    host.remove()
  })

  async function render(profileId: string, profileName: string) {
    await act(async () => {
      root.render(<QueryClientProvider client={client}><RequestsView key={profileId} profileId={profileId} profileName={profileName} /></QueryClientProvider>)
      await Promise.resolve()
    })
  }

  async function search(query: string) {
    const input = host.querySelector<HTMLInputElement>("#seerr-title-search")!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(input, query)
      input.dispatchEvent(new Event("input", { bubbles: true }))
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
  }

  it("keeps search results scoped to the selected profile while an earlier profile request is pending", async () => {
    let finishFirst: ((value: ReturnType<typeof ready>) => void) | undefined
    mocks.api.mockImplementation((path: string) => {
      if (path.includes("profile-one")) return new Promise((resolve) => { finishFirst = resolve })
      return Promise.resolve(ready("Profile Two Movie", "approved"))
    })

    await render("profile-one", "Profile One")
    await search("same title")
    expect(mocks.api).toHaveBeenCalledWith(expect.stringContaining("/profiles/profile-one/seerr/search"))

    await render("profile-two", "Profile Two")
    expect(host.textContent).not.toContain("Profile One Movie")
    await search("same title")
    await vi.waitFor(() => expect(host.textContent).toContain("Profile Two Movie"))
    expect(host.textContent).toContain("Approved")

    await act(async () => {
      finishFirst?.(ready("Profile One Movie"))
      await Promise.resolve()
    })
    expect(host.textContent).toContain("Profile Two Movie")
    expect(host.textContent).not.toContain("Profile One Movie")
  })

  it("shows empty and profile-unlinked states without offering a request action", async () => {
    mocks.api.mockResolvedValueOnce({ state: "ready", items: [], hasMore: false })
      .mockResolvedValueOnce({ state: "profile-unlinked" })
    await render("profile-one", "Profile One")
    await search("no match")
    await vi.waitFor(() => expect(host.textContent).toContain("No matching titles"))
    expect(host.querySelector("button[type=submit]")?.textContent).toContain("Search")
    expect([...host.querySelectorAll("button")].some((button) => /request now|submit request/i.test(button.textContent ?? ""))).toBe(false)

    await render("profile-two", "Profile Two")
    await search("unlinked")
    await vi.waitFor(() => expect(host.textContent).toContain("This profile isn’t linked"))
  })

  it("distinguishes an unconfigured server route from a temporary Seerr outage", async () => {
    mocks.api.mockRejectedValueOnce(new ApiError(404, "Route not found"))
    await render("profile-one", "Profile One")
    await search("movie")
    await vi.waitFor(() => expect(host.textContent).toContain("Add to Library is not configured"))

    mocks.api.mockRejectedValueOnce(new ApiError(502, '{"message":"Seerr search is unavailable"}'))
    await render("profile-two", "Profile Two")
    await search("movie")
    await vi.waitFor(() => expect(host.textContent).toContain("Add to Library is temporarily unavailable"))
    expect([...host.querySelectorAll("button")].some((button) => button.textContent?.includes("Retry search"))).toBe(true)
  })

  it("submits only after an explicit mock action and shows queued then available status", async () => {
    mocks.api
      .mockResolvedValueOnce(ready("Fixture Movie", "not-requested", "mock"))
      .mockResolvedValueOnce({ state: "queued", mediaId: 1, mediaType: "movie", availability: "pending", requestStatus: "pending-approval" })
      .mockResolvedValueOnce(ready("Fixture Movie", "approved", "mock"))
    await render("profile-one", "Profile One")
    await search("fixture movie")
    await vi.waitFor(() => expect(host.textContent).toContain("Fixture Movie"))
    expect(host.querySelector("h1")?.textContent).toBe("Add to Library")
    expect(mocks.api).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain("This local mock does not contact Seerr")
    expect([...host.querySelectorAll("button")].some((button) => button.textContent?.includes("Simulate request"))).toBe(true)

    await act(async () => {
      const requestButton = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Simulate request"))!
      requestButton.click()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(host.textContent).toContain("Queued in the local mock"))
    expect(mocks.api).toHaveBeenLastCalledWith(
      "/v1/profiles/profile-one/seerr/requests",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ mediaId: 1, mediaType: "movie" }) }),
    )
    expect(mocks.api.mock.calls[1][1]?.body).not.toContain("userId")

    await act(async () => {
      ;[...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Refresh status"))!.click()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(host.textContent).toContain("Approved"))
  })

  it("keeps ordinary server search results read-only when mock mode is absent", async () => {
    mocks.api.mockResolvedValueOnce(ready("Ordinary server result"))
    await render("profile-one", "Profile One")
    await search("ordinary")
    await vi.waitFor(() => expect(host.textContent).toContain("Ordinary server result"))
    expect(host.textContent).toContain("Live request submission is disabled")
    expect([...host.querySelectorAll("button")].some((button) => /Simulate request|Simulate selected seasons/.test(button.textContent ?? ""))).toBe(false)
    expect(mocks.api).toHaveBeenCalledTimes(1)
  })

  it("does not retry ambiguous or duplicate mock writes", async () => {
    mocks.api
      .mockResolvedValueOnce(ready("Fixture Movie", "not-requested", "mock"))
      .mockRejectedValueOnce(new ApiError(503, "offline"))
    await render("profile-one", "Profile One")
    await search("fixture movie")
    await vi.waitFor(() => expect(host.textContent).toContain("Fixture Movie"))
    await act(async () => {
      ;[...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Simulate request"))!.click()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(host.textContent).toContain("not retried"))
    expect(mocks.api).toHaveBeenCalledTimes(2)
    expect(mocks.api.mock.calls[1][1]?.method).toBe("POST")
  })
})
