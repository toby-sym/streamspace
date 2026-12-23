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

function ready(title: string, requestStatus: "approved" | "not-requested" = "not-requested", submissionMode?: "mock" | "live") {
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
    mocks.api.mockImplementation(async (path: string) =>
      path.endsWith("/seerr/connection")
        ? { state: "profile-unlinked", canUnlink: false }
        : undefined,
    )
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
      if (path.endsWith("/seerr/connection")) return Promise.resolve({ state: "ready-for-read", canUnlink: true })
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

  it("renders the profile's read-only request status and labels synthetic nonempty fixtures", async () => {
    mocks.api.mockImplementation(async (path: string) => {
      if (path.endsWith("/seerr/connection")) return { state: "ready-for-read", canUnlink: true }
      if (path.endsWith("/seerr/requests")) return {
        state: "ready-for-read",
        requests: [{ type: "movie", title: "Synthetic Fixture Movie", availability: "pending", requestStatus: "pending-approval" }],
        hasMore: false,
        syntheticFixture: true,
      }
      return undefined
    })
    await render("profile-one", "Profile One")
    await vi.waitFor(() => expect(host.textContent).toContain("Synthetic Fixture Movie"))
    expect(host.textContent).toContain("Synthetic test fixture — not a real Seerr request.")
    expect(host.textContent).toContain("Pending Approval")
    expect([...host.querySelectorAll("button")].some((button) => /submit request|request now/i.test(button.textContent ?? ""))).toBe(false)
    expect(mocks.api).toHaveBeenCalledWith("/v1/profiles/profile-one/seerr/requests")
  })

  it("shows empty and profile-unlinked states without offering a request action", async () => {
    mocks.api.mockImplementation(async (path: string) => {
      if (path.endsWith("/seerr/connection")) return { state: "profile-unlinked", canUnlink: false }
      if (path.includes("profile-one")) return { state: "ready", items: [], hasMore: false }
      return { state: "profile-unlinked" }
    })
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
    mocks.api.mockImplementation(async (path: string) => {
      if (path.endsWith("/seerr/connection")) return { state: "profile-unlinked", canUnlink: false }
      throw new ApiError(404, "Route not found")
    })
    await render("profile-one", "Profile One")
    await search("movie")
    await vi.waitFor(() => expect(host.textContent).toContain("Add to Library is not configured"))

    mocks.api.mockImplementation(async (path: string) => {
      if (path.endsWith("/seerr/connection")) return { state: "profile-unlinked", canUnlink: false }
      throw new ApiError(502, '{"message":"Seerr search is unavailable"}')
    })
    await render("profile-two", "Profile Two")
    await search("movie")
    await vi.waitFor(() => expect(host.textContent).toContain("Add to Library is temporarily unavailable"))
    expect([...host.querySelectorAll("button")].some((button) => button.textContent?.includes("Retry search"))).toBe(true)
  })

  it("shows permission readiness and unlinks only the selected profile", async () => {
    const linked = new Set(["profile-one", "profile-two"])
    mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
      if (!path.endsWith("/seerr/connection")) return undefined
      const profile = path.includes("profile-one") ? "profile-one" : "profile-two"
      if (options?.method === "DELETE") {
        linked.delete(profile)
        return { state: "profile-unlinked", canUnlink: false }
      }
      return linked.has(profile)
        ? { state: profile === "profile-one" ? "ready-for-read" : "no-request-permission", canUnlink: true }
        : { state: "profile-unlinked", canUnlink: false }
    })

    await render("profile-one", "Profile One")
    await vi.waitFor(() => expect(host.textContent).toContain("Ready to read this profile’s request status"))
    expect(host.textContent).toContain("Live request submission is disabled")
    const unlink = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Unlink Profile One"))
    expect(unlink).toBeTruthy()

    await act(async () => {
      unlink?.click()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(host.textContent).toContain("Profile One is not linked"))

    await render("profile-two", "Profile Two")
    await vi.waitFor(() => expect(host.textContent).toContain("no request permission"))
    expect(host.textContent).not.toContain("Profile One is not linked")
    expect(linked.has("profile-two")).toBe(true)
    expect(linked.has("profile-one")).toBe(false)
  })

  it("shows an expired session as a reconnection state while keeping writes preview-only", async () => {
    mocks.api.mockImplementation(async (path: string) =>
      path.endsWith("/seerr/connection")
        ? { state: "session-expired", canUnlink: true }
        : ready("Expired session fixture"),
    )
    await render("profile-one", "Profile One")
    await vi.waitFor(() => expect(host.textContent).toContain("The linked Seerr session expired"))
    expect(host.textContent).toContain("live submissions remain disabled")
    expect([...host.querySelectorAll("button")].some((button) => button.textContent?.includes("Unlink Profile One"))).toBe(true)
    expect(mocks.api).toHaveBeenCalledTimes(1)
  })

  it("submits only after an explicit mock action and shows queued then available status", async () => {
    let searchCount = 0
    mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path.endsWith("/seerr/connection")) return { state: "ready-for-read", canUnlink: false }
      if (path.endsWith("/seerr/requests") && options?.method !== "POST") return { state: "ready-for-read", requests: [], hasMore: false }
      if (options?.method === "POST") {
        return { state: "queued", mediaId: 1, mediaType: "movie", availability: "pending", requestStatus: "pending-approval" }
      }
      searchCount += 1
      return ready("Fixture Movie", searchCount === 1 ? "not-requested" : "approved", "mock")
    })
    await render("profile-one", "Profile One")
    await search("fixture movie")
    await vi.waitFor(() => expect(host.textContent).toContain("Fixture Movie"))
    expect(host.querySelector("h1")?.textContent).toBe("Add to Library")
    expect(mocks.api).toHaveBeenCalledTimes(3)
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
    expect(mocks.api.mock.calls.at(-1)?.[1]?.body).not.toContain("userId")

    await act(async () => {
      ;[...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Refresh status"))!.click()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(host.textContent).toContain("Approved"))
  })

  it("keeps ordinary server search results read-only when mock mode is absent", async () => {
    mocks.api.mockImplementation(async (path: string) =>
      path.endsWith("/seerr/connection")
        ? { state: "profile-unlinked", canUnlink: false }
        : ready("Ordinary server result"),
    )
    await render("profile-one", "Profile One")
    await search("ordinary")
    await vi.waitFor(() => expect(host.textContent).toContain("Ordinary server result"))
    expect([...host.querySelectorAll("button")].some((button) => /Simulate request|Simulate selected seasons/.test(button.textContent ?? ""))).toBe(false)
    expect(mocks.api).toHaveBeenCalledTimes(2)
  })

  it("does not retry ambiguous or duplicate mock writes", async () => {
    mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path.endsWith("/seerr/connection")) return { state: "ready-for-read", canUnlink: false }
      if (options?.method === "POST") throw new ApiError(503, "offline")
      return ready("Fixture Movie", "not-requested", "mock")
    })
    await render("profile-one", "Profile One")
    await search("fixture movie")
    await vi.waitFor(() => expect(host.textContent).toContain("Fixture Movie"))
    await act(async () => {
      ;[...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Simulate request"))!.click()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(host.textContent).toContain("not retried"))
    expect(mocks.api).toHaveBeenCalledTimes(4)
    expect(mocks.api.mock.calls.at(-1)?.[1]?.method).toBe("POST")
  })

  it("links one profile with an explicit form and clears the password after verification", async () => {
    let linked = false
    mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path.endsWith("/seerr/connection")) {
        if (options?.method === "POST") {
          linked = true
          expect(options.body).toBe(JSON.stringify({ email: "one@example.test", password: "synthetic-password" }))
          return { state: "linked" }
        }
        return linked
          ? { state: "ready-for-read", canUnlink: true, canLink: true }
          : { state: "profile-unlinked", canUnlink: false, canLink: true }
      }
      if (path.endsWith("/seerr/requests")) return { state: "ready-for-read", requests: [], hasMore: false }
      return undefined
    })
    await render("profile-one", "Profile One")
    await vi.waitFor(() => expect(host.textContent).toContain("Link this profile to its own non-admin Seerr account"))
    const email = host.querySelector<HTMLInputElement>("#seerr-link-email")!
    const password = host.querySelector<HTMLInputElement>("#seerr-link-password")!
    await act(async () => {
      const emailSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      emailSetter.call(email, "one@example.test")
      email.dispatchEvent(new Event("input", { bubbles: true }))
      const passwordSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      passwordSetter.call(password, "synthetic-password")
      password.dispatchEvent(new Event("input", { bubbles: true }))
      await Promise.resolve()
    })
    await act(async () => {
      const form = email.closest("form")!
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(host.textContent).toContain("linked to Seerr"))
    expect(host.querySelector<HTMLInputElement>("#seerr-link-password")).toBeNull()
    expect(host.textContent).not.toContain("synthetic-password")
  })

  it("requires a second explicit confirmation before a live request is sent", async () => {
    mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path.endsWith("/seerr/connection")) return { state: "ready-for-read", canUnlink: true, canLink: false }
      if (path.endsWith("/seerr/requests") && options?.method !== "POST") return { state: "ready-for-read", requests: [], hasMore: false }
      if (options?.method === "POST") return { state: "submitted" }
      return ready("Verified Synthetic Movie", "not-requested", "live")
    })
    await render("profile-one", "Profile One")
    await search("verified synthetic movie")
    await vi.waitFor(() => expect(host.textContent).toContain("Verified Synthetic Movie"))
    await act(async () => {
      ;[...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Review request"))!.click()
      await Promise.resolve()
    })
    expect(host.textContent).toContain("Confirm request")
    expect(host.textContent).toContain("Request Verified Synthetic Movie for Profile One’s linked Seerr account")
    expect(mocks.api.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false)
    await act(async () => {
      ;[...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Submit request"))!.click()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(host.textContent).toContain("Seerr accepted the request"))
    expect(mocks.api).toHaveBeenCalledWith(
      "/v1/profiles/profile-one/seerr/requests",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ mediaId: 1, mediaType: "movie" }) }),
    )
  })

  it("submits only the selected TV seasons after explicit confirmation", async () => {
    mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path.endsWith("/seerr/connection")) return { state: "ready-for-read", canUnlink: true, canLink: false }
      if (path.endsWith("/seerr/requests") && options?.method !== "POST") return { state: "ready-for-read", requests: [], hasMore: false }
      if (options?.method === "POST") return { state: "submitted" }
      return {
        state: "ready",
        items: [{
          id: 88,
          type: "series",
          title: "Verified Synthetic Series",
          availability: "available",
          requestStatus: "not-requested",
          seasons: [1, 2, 3],
        }],
        hasMore: false,
        submissionMode: "live",
      }
    })

    await render("profile-one", "Profile One")
    await search("verified synthetic series")
    await vi.waitFor(() => expect(host.textContent).toContain("Choose seasons to request"))
    const seasonInputs = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    expect(seasonInputs).toHaveLength(3)
    await act(async () => {
      seasonInputs[0]!.click()
      seasonInputs[2]!.click()
      await Promise.resolve()
    })
    await act(async () => {
      ;[...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Review selected seasons"))!.click()
      await Promise.resolve()
    })
    expect(host.textContent).toContain("Request Verified Synthetic Series, seasons 1, 3 for Profile One’s linked Seerr account")
    expect(mocks.api.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false)
    await act(async () => {
      ;[...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Submit request"))!.click()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(host.textContent).toContain("Seerr accepted the request"))
    expect(mocks.api).toHaveBeenCalledWith(
      "/v1/profiles/profile-one/seerr/requests",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ mediaId: 88, mediaType: "tv", seasons: [1, 3] }) }),
    )
  })
})
