// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { JellyfinLibraryPreview } from "./jellyfin-library-preview"

const mocks = vi.hoisted(() => ({ api: vi.fn() }))
vi.mock("../lib/api", async (original) => ({
  ...(await original<object>()),
  api: mocks.api,
}))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const profileOne = "profile-one"
const profileTwo = "profile-two"

describe("Jellyfin library preview", () => {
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

  async function renderProfile(profileId: string, privatePlaybackEnabled = false) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <JellyfinLibraryPreview
            profileId={profileId}
            privatePlaybackEnabled={privatePlaybackEnabled}
          />
        </QueryClientProvider>,
      )
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
  }

  it("requests through the active profile route and never keeps the previous profile title visible", async () => {
    mocks.api.mockImplementation(async (path: string) => {
      if (path === `/v1/profiles/${profileOne}/jellyfin/library`) {
        return { state: "ready", items: [{ id: "jellyfin:one", type: "movie", name: "Profile One Fixture" }] }
      }
      if (path === `/v1/profiles/${profileTwo}/jellyfin/library`) {
        return { state: "ready", items: [{ id: "jellyfin:two", type: "movie", name: "Profile Two Fixture" }] }
      }
      throw new Error(`Unexpected route: ${path}`)
    })

    await renderProfile(profileOne)
    expect(host.textContent).toContain("Profile One Fixture")
    expect(host.textContent).not.toContain("Profile Two Fixture")
    expect(host.textContent).toContain("Browse only · playback not connected")

    await renderProfile(profileTwo)
    expect(host.textContent).toContain("Profile Two Fixture")
    expect(host.textContent).not.toContain("Profile One Fixture")
    expect(mocks.api.mock.calls.map(([path]) => path)).toEqual([
      `/v1/profiles/${profileOne}/jellyfin/library`,
      `/v1/profiles/${profileTwo}/jellyfin/library`,
    ])
  })

  it("enables direct MP4 playback only when the private composition opts in", async () => {
    mocks.api.mockResolvedValue({
      state: "ready",
      items: [{ id: "jellyfin:fixture-item", type: "movie", name: "Private Fixture Movie" }],
    })
    await renderProfile(profileOne, true)
    let play = host.querySelector<HTMLButtonElement>("button")
    for (let attempt = 0; !play && attempt < 50; attempt += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
      play = host.querySelector<HTMLButtonElement>("button")
    }
    expect(play?.textContent).toContain("Play")
    expect(host.textContent).toContain("configured private HTTPS entry")
    const video = host.querySelector<HTMLVideoElement>("video")!
    vi.spyOn(video, "load").mockImplementation(() => {})
    const playSpy = vi.spyOn(video, "play").mockResolvedValue()
    await act(async () => play?.click())
    expect(video.getAttribute("src")).toBe("/private/jellyfin/profile-one/jellyfin%3Afixture-item")
    expect(playSpy).toHaveBeenCalledOnce()
    expect(host.textContent).toContain("Playing Private Fixture Movie from this private Jellyfin trial.")
    expect(host.textContent).not.toContain("fixture-item")
  })

  it("gives private-network recovery guidance after a media load failure", async () => {
    mocks.api.mockResolvedValue({
      state: "ready",
      items: [{ id: "jellyfin:fixture-item", type: "movie", name: "Private Fixture Movie" }],
    })
    await renderProfile(profileOne, true)
    const video = host.querySelector<HTMLVideoElement>("video")!
    vi.spyOn(video, "load").mockImplementation(() => {})
    vi.spyOn(video, "play").mockResolvedValue()
    const play = [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("Play"))
    expect(play).toBeDefined()
    await act(async () => play?.click())
    await act(async () => video.dispatchEvent(new Event("error")))
    expect(host.textContent).toContain("private-network connection")
    expect(host.textContent).toContain("browser compatibility")
    expect([...host.querySelectorAll("button")].some((button) => button.textContent?.includes("Try again"))).toBe(true)
    expect(host.textContent).not.toContain("/private/jellyfin/")
  })

  it("updates Continue Watching from saved progress and removes a completed title", async () => {
    const item = { id: "jellyfin:live-progress", type: "movie", name: "Progress Fixture" }
    let saved: Record<string, unknown> | null = null
    mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path === `/v1/profiles/${profileOne}/jellyfin/library`) return { state: "ready", items: [item] }
      if (path === `/private/jellyfin/${profileOne}/jellyfin%3Alive-progress/progress`) {
        if (options?.method !== "PUT") return { item: saved }
        const body = JSON.parse(String(options.body)) as { positionMs: number; durationMs: number; name: string }
        const watched = body.positionMs >= body.durationMs * 0.9
        saved = {
          videoId: item.id,
          mediaType: "movie",
          mediaId: item.id,
          name: body.name,
          positionMs: watched ? body.durationMs : body.positionMs,
          durationMs: body.durationMs,
          watched,
          dismissed: false,
          continueWatching: true,
          updatedAt: new Date().toISOString(),
        }
        return { item: saved }
      }
      throw new Error("Unexpected fixture request")
    })

    await renderProfile(profileOne, true)
    expect(host.textContent).not.toContain("Continue Watching")
    const video = host.querySelector<HTMLVideoElement>("video")!
    vi.spyOn(video, "load").mockImplementation(() => {})
    vi.spyOn(video, "play").mockResolvedValue()
    Object.defineProperty(video, "duration", { configurable: true, value: 60 })
    Object.defineProperty(video, "currentTime", { configurable: true, writable: true, value: 12 })

    const play = host.querySelector<HTMLButtonElement>("button")!
    await act(async () => {
      play.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await act(async () => {
      video.dispatchEvent(new Event("pause", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(mocks.api.mock.calls.some(([path, options]) => (
      path === `/private/jellyfin/${profileOne}/jellyfin%3Alive-progress/progress` &&
      (options as RequestInit | undefined)?.method === "PUT"
    ))).toBe(true)
    expect(host.textContent).toContain("Resume Progress Fixture")
    expect(host.textContent).toContain("0:12 of 1:00")

    Object.defineProperty(video, "currentTime", { configurable: true, writable: true, value: 60 })
    await act(async () => {
      video.dispatchEvent(new Event("ended", { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (!host.textContent?.includes("Continue Watching") && host.textContent?.includes("Completed")) break
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
    }
    expect(saved).toMatchObject({ watched: true, positionMs: 60_000 })
    expect(host.textContent).not.toContain("Continue Watching")
    expect(host.textContent).toContain("Completed")
  })

  it("shows profile-scoped Continue Watching, resumes only the selected title, and keeps completed items out", async () => {
    const movieOne = { id: "jellyfin:movie-one", type: "movie", name: "Profile One Movie" }
    const movieTwo = { id: "jellyfin:movie-two", type: "movie", name: "Profile Two Movie" }
    const progressOne = {
      videoId: movieOne.id,
      mediaType: "movie",
      mediaId: movieOne.id,
      name: movieOne.name,
      positionMs: 12_000,
      durationMs: 60_000,
      watched: false,
      dismissed: false,
      continueWatching: true,
      updatedAt: "2026-08-10T12:00:00.000Z",
    }
    const completedTwo = {
      ...progressOne,
      videoId: movieTwo.id,
      mediaId: movieTwo.id,
      name: movieTwo.name,
      positionMs: 60_000,
      watched: true,
      continueWatching: true,
      updatedAt: "2026-08-11T12:00:00.000Z",
    }
    mocks.api.mockImplementation(async (path: string) => {
      if (path === `/v1/profiles/${profileOne}/jellyfin/library`) return { state: "ready", items: [movieOne] }
      if (path === `/v1/profiles/${profileTwo}/jellyfin/library`) return { state: "ready", items: [movieTwo] }
      if (path === `/private/jellyfin/${profileOne}/jellyfin%3Amovie-one/progress`) return { item: progressOne }
      if (path === `/private/jellyfin/${profileTwo}/jellyfin%3Amovie-two/progress`) return { item: completedTwo }
      throw new Error("Unexpected fixture request")
    })

    await renderProfile(profileOne, true)
    expect(host.textContent).toContain("Continue Watching")
    expect(host.textContent).toContain("Resume Profile One Movie")
    expect(host.textContent).toContain("0:12 of 1:00")
    expect(host.textContent).not.toContain("Profile Two Movie")

    await renderProfile(profileTwo, true)
    for (let attempt = 0; !host.textContent?.includes("Completed") && attempt < 50; attempt += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    }
    expect(host.textContent).not.toContain("Continue Watching")
    expect(host.textContent).toContain("Completed")
    expect(host.textContent).toContain("Profile Two Movie")
    expect(host.textContent).not.toContain("Profile One Movie")
    expect(mocks.api.mock.calls.some(([path]) => String(path).includes("/v1/profiles/"))).toBe(true)

    client.clear()
    await renderProfile(profileOne, true)
    expect(host.textContent).toContain("Resume Profile One Movie")
    expect(host.textContent).toContain("0:12 of 1:00")
    expect(host.textContent).not.toContain("Profile Two Movie")
  })

  it("explains that Jellyfin is unconfigured when the opt-in route is disabled", async () => {
    mocks.api.mockRejectedValue(new Error(JSON.stringify({ statusCode: 404 })))
    await renderProfile(profileOne)
    expect(host.textContent).toContain("Jellyfin is not configured for this Streamspace server.")
    expect(host.textContent).not.toContain("Profile One Fixture")
  })

  it("distinguishes an enabled Jellyfin feature from an unlinked profile", async () => {
    mocks.api.mockResolvedValue({ state: "profile-unlinked", items: [] })
    await renderProfile(profileOne)
    expect(host.textContent).toContain("This Streamspace profile is not linked to a Jellyfin user.")
    expect(host.textContent).not.toContain("No movies are available")
  })

  it("shows a generic unavailable state without leaking server diagnostics", async () => {
    mocks.api
      .mockRejectedValueOnce(
        new Error(
          JSON.stringify({
            statusCode: 502,
            message: "upstream token and URL must remain private",
          }),
        ),
      )
      .mockResolvedValueOnce({ state: "ready", items: [] })
    await renderProfile(profileOne)
    expect(host.textContent).toContain("The configured Jellyfin library is unavailable.")
    expect(host.textContent).not.toContain("upstream token")
    const retry = host.querySelector<HTMLButtonElement>("button")
    expect(retry?.textContent).toBe("Retry")
    await act(async () => {
      retry?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(host.textContent).toContain("No movies are available in the configured Jellyfin library")
    expect(mocks.api).toHaveBeenCalledTimes(2)
  })
})
