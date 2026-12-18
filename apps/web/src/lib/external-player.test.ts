// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { openInExternalPlayer as handoffExternalPlayer } from "./external-player"

afterEach(() => {
  delete window.__CONDUIT_ELECTRON__
  vi.restoreAllMocks()
})

describe("external player handoff", () => {
  it("uses the native player bridge when available", async () => {
    const openInExternalPlayer = vi.fn().mockResolvedValue(undefined)
    window.__CONDUIT_ELECTRON__ = {
      openInExternalPlayer,
    } as unknown as NonNullable<Window["__CONDUIT_ELECTRON__"]>

    await handoffExternalPlayer("https://media.example/movie.mp4", "Movie")

    expect(openInExternalPlayer).toHaveBeenCalledWith("https://media.example/movie.mp4", "Movie")
  })

  it("does not download a playlist in a browser", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click")

    await expect(handoffExternalPlayer("https://media.example/movie.mp4", "Movie")).rejects.toThrow(
      "External playback is unavailable in this client.",
    )

    expect(click).not.toHaveBeenCalled()
  })
})
