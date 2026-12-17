// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Player } from "./player"

vi.mock("../lib/progress", () => ({
  usePlaybackProgress: () => ({
    progress: { isSuccess: true, data: null },
    save: vi.fn().mockResolvedValue(undefined),
  }),
}))
vi.mock("../lib/desktop", async (original) => ({
  ...(await original<typeof import("../lib/desktop")>()),
  isDesktop: () => false,
}))
vi.mock("../lib/core", async (original) => ({
  ...(await original<object>()),
  coreValue: (action: { type?: string; language?: string }) =>
    action.type === "languageCode" ? (action.language?.slice(0, 2) ?? null) : null,
}))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

function track(language: string): TextTrack {
  return { language, label: language, mode: "disabled", cues: [] } as unknown as TextTrack
}

describe("browser player shortcuts", () => {
  let host: HTMLDivElement
  let root: Root
  let video: HTMLVideoElement
  let mediaLoadCount = 0
  const english = track("en")
  const next = vi.fn()
  const close = vi.fn()

  beforeEach(async () => {
    vi.useFakeTimers()
    english.mode = "disabled"
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    vi.spyOn(HTMLMediaElement.prototype, "textTracks", "get").mockReturnValue(
      Object.assign([], {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as TextTrackList,
    )
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {
      mediaLoadCount++
    })
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined)
    await act(async () => {
      root.render(
        <Player
          url="https://example.test/video.mp4"
          type="movie"
          videoId="movie"
          profileId="profile"
          progressMetadata={{ mediaType: "movie", mediaId: "movie", name: "Movie" }}
          addons={[]}
          onNextEpisode={next}
          onClose={close}
        />,
      )
    })
    video = host.querySelector("video")!
    Object.defineProperty(video, "textTracks", {
      value: Object.assign([english], { addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      configurable: true,
    })
    Object.defineProperty(video, "readyState", { value: 1, configurable: true })
    await act(async () => video.dispatchEvent(new Event("loadedmetadata")))
    mediaLoadCount = 0
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.useRealTimers()
    next.mockClear()
    close.mockClear()
  })

  function press(key: string, init: KeyboardEventInit = {}) {
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }))
    })
  }

  const flash = () => host.querySelector('[aria-live="polite"]')?.textContent

  it("gives browser player controls visible keyboard focus and button semantics", () => {
    const play = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Play"], button[aria-label="Pause"]',
    )!
    const back = host.querySelector<HTMLButtonElement>('button[aria-label="Back to details"]')!
    const controls = host.querySelectorAll(".web-player-controls")

    expect(controls).toHaveLength(2)
    for (const button of [play, back]) {
      expect(button.type).toBe("button")
      expect(button.className).toContain("focus-visible:ring-2")
      button.focus()
      expect(document.activeElement).toBe(button)
    }
  })

  it("controls volume, speed, and playback from the keyboard", () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
    video.volume = 0.5

    press("ArrowUp")
    expect(video.volume).toBeCloseTo(0.55)
    expect(flash()).toBe("Volume 55%")

    press("m")
    expect(video.muted).toBe(true)

    press("]")
    expect(video.playbackRate).toBe(1.25)
    expect(flash()).toBe("1.25×")

    press(" ")
    expect(play).toHaveBeenCalled()

    press("N", { shiftKey: true })
    expect(next).toHaveBeenCalledOnce()
  })

  it("toggles subtitles off and back on", async () => {
    expect(english.mode).toBe("showing")

    await act(async () => press("c"))
    expect(english.mode).toBe("disabled")
    expect(flash()).toBe("Subtitles off")

    await act(async () => press("c"))
    expect(english.mode).toBe("showing")
  })

  it("leaves keys typed into fields alone", () => {
    const field = document.createElement("input")
    host.append(field)
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true }))
    expect(video.muted).toBe(false)
  })

  it("shows actionable browser access guidance when a source cannot be fetched", async () => {
    Object.defineProperty(video, "error", {
      configurable: true,
      value: { code: 2 },
    })

    await act(async () => video.dispatchEvent(new Event("error")))

    expect(host.textContent).toContain("Could not play this stream")
    expect(host.textContent).toContain("CORS")
    expect(host.textContent).toContain("byte-range")
  })

  it("offers same-source retry and a separate route back to the source list", async () => {
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      writable: true,
      value: 45,
    })
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 120,
    })
    Object.defineProperty(video, "error", {
      configurable: true,
      value: { code: 2 },
    })
    await act(async () => video.dispatchEvent(new Event("error")))

    const retry = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "Retry this source",
    )
    const chooseAnother = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "Choose another source",
    )
    expect(retry).toBeDefined()
    expect(chooseAnother).toBeDefined()
    expect(retry?.className).toContain("focus-visible:ring-2")
    expect(retry?.className).toContain("w-full")
    retry?.focus()
    expect(document.activeElement).toBe(retry)

    const loadCount = mediaLoadCount
    await act(async () => retry?.click())
    expect(mediaLoadCount).toBeGreaterThan(loadCount)
    expect(host.textContent).not.toContain("Could not play this stream")
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"))
      video.dispatchEvent(new Event("durationchange"))
    })
    expect(video.currentTime).toBe(45)

    await act(async () => video.dispatchEvent(new Event("error")))
    const sourceButton = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "Choose another source",
    )
    await act(async () => sourceButton?.click())
    expect(close).toHaveBeenCalledOnce()
  })
})
