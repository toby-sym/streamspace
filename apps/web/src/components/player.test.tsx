// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Player } from "./player"

const { hlsIsSupported } = vi.hoisted(() => ({ hlsIsSupported: vi.fn(() => false) }))

vi.mock("hls.js", () => ({
  default: class HlsMock {
    static isSupported = hlsIsSupported
  },
}))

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
vi.mock("../lib/core", () => ({
  loadSubtitles: vi.fn().mockResolvedValue([]),
  coreValue: (action: {
    type?: string
    language?: string
    info?: { title?: string; languageName?: string; codec?: string }
  }) => {
    if (action.type === "languageCode") return action.language?.slice(0, 2) ?? null
    if (action.type === "audioTrackDisplay") {
      return {
        primary: action.info?.title || "Audio",
        secondary: [action.info?.languageName, action.info?.codec].filter(Boolean).join(" · "),
      }
    }
    return null
  },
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
    hlsIsSupported.mockClear()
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

  it("hands the selected direct stream to VLC only on tap and keeps copy fallback private", async () => {
    const source = "https://media.fixture.invalid/episode.m3u8?sig=fixture-private%2Bvalue"
    await act(async () => {
      root.render(
        <Player
          url={source}
          type="movie"
          videoId="movie"
          profileId="profile"
          progressMetadata={{ mediaType: "movie", mediaId: "movie", name: "Movie" }}
          addons={[]}
          onClose={close}
        />,
      )
    })

    const handoff = host.querySelector<HTMLAnchorElement>(
      'a[aria-label="Open selected stream in VLC"]',
    )
    expect(handoff).not.toBeNull()
    const callback = new URL(handoff!.getAttribute("href")!)
    expect(callback.protocol).toBe("vlc-x-callback:")
    expect(callback.searchParams.get("url")).toBe(source)
    expect(host.textContent).not.toContain("fixture-private")

    // Prevent jsdom from navigating to the custom scheme while exercising the user action.
    handoff!.addEventListener("click", (event) => event.preventDefault())
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard")
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    })
    try {
      await act(async () => handoff!.click())
      expect(host.textContent).toContain("If VLC did not open")

      const copy = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Copy link for VLC",
      )
      expect(copy).toBeDefined()
      await act(async () => copy!.click())
      expect(writeText).toHaveBeenCalledOnce()
      expect(writeText).toHaveBeenCalledWith(source)
      expect(host.textContent).toContain("Selected stream link copied")
      expect(host.textContent).not.toContain("fixture-private")
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, "clipboard", originalClipboard)
      } else {
        Reflect.deleteProperty(navigator, "clipboard")
      }
    }
  })

  it("uses native HLS when advertised and skips the JavaScript HLS route", async () => {
    const url = "https://media.fixture.invalid/episode.m3u8?sig=fixture-signature"
    const canPlayType = vi
      .spyOn(HTMLMediaElement.prototype, "canPlayType")
      .mockImplementation((mimeType) =>
        mimeType === "application/vnd.apple.mpegurl" ? "probably" : "",
      )

    await act(async () => {
      root.render(
        <Player
          url={url}
          type="movie"
          videoId="movie"
          profileId="profile"
          progressMetadata={{ mediaType: "movie", mediaId: "movie", name: "Movie" }}
          addons={[]}
          onClose={close}
        />,
      )
    })

    await act(async () => {
      vi.useRealTimers()
      await new Promise((resolve) => setTimeout(resolve, 25))
    })

    expect(canPlayType).toHaveBeenCalledWith("application/vnd.apple.mpegurl")
    expect(hlsIsSupported).not.toHaveBeenCalled()
    expect(host.querySelector("video")?.src).toBe(url)
    expect(host.textContent).not.toContain("fixture-signature")
  })

  it("keeps episode navigation available without offering a missing next episode", async () => {
    await act(async () => {
      root.render(
        <Player
          url="https://example.test/final-episode.mp4"
          type="series"
          videoId="series:1:10"
          profileId="profile"
          progressMetadata={{ mediaType: "series", mediaId: "series", name: "Example" }}
          addons={[]}
          seriesContext={{
            name: "Example",
            videos: [{ id: "series:1:10", season: 1, episode: 10, title: "The Finale" }],
            progress: [],
            currentVideoId: "series:1:10",
          }}
          onSelectEpisode={vi.fn()}
          onClose={close}
        />,
      )
    })

    expect(host.querySelector('button[aria-label="Open episode list"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label^="Next episode"]')).toBeNull()
    expect(host.querySelector('[aria-label^="Next on"]')).toBeNull()
  })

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

  it("moves keyboard focus into the timeline when playback opens", () => {
    const seek = host.querySelector<HTMLInputElement>('input[type="range"][aria-label="Seek"]')!
    expect(document.activeElement).toBe(seek)
  })

  it("announces timeline time and provides touch-sized timeline and transport targets", async () => {
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      writable: true,
      value: 45,
    })
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 120,
    })
    await act(async () => {
      video.dispatchEvent(new Event("durationchange"))
      video.dispatchEvent(new Event("timeupdate"))
    })

    const seek = host.querySelector<HTMLInputElement>('input[type="range"][aria-label="Seek"]')!
    const play = host.querySelector<HTMLButtonElement>('button[aria-label="Play"]')!
    const nextEpisode = host.querySelector<HTMLButtonElement>('button[aria-label="Next episode"]')!

    expect(seek.tabIndex).toBe(0)
    expect(seek.className).toContain("h-11")
    expect(seek.getAttribute("aria-valuetext")).toBe("0:45 of 2:00")
    expect(play.className).toContain("size-11")
    expect(play.className).toContain("sm:size-10")
    expect(nextEpisode.className).toContain("size-11")
    expect(nextEpisode.className).toContain("focus-visible:ring-2")
  })

  it("opens labeled track dialogs by keyboard and returns focus on Escape", async () => {
    const audioTracks = [
      { label: "English", language: "en", enabled: true },
      { label: "Français", language: "fr", enabled: false },
    ]
    Object.defineProperty(video, "audioTracks", { configurable: true, value: audioTracks })
    await act(async () => video.dispatchEvent(new Event("loadedmetadata")))

    const audioButton = host.querySelector<HTMLButtonElement>('button[aria-label^="Audio"]')!
    expect(audioButton.getAttribute("aria-haspopup")).toBe("dialog")
    expect(audioButton.getAttribute("aria-expanded")).toBe("false")

    await act(async () => press("a"))
    const audioDialog = host.querySelector<HTMLElement>('[role="dialog"]')!
    expect(audioDialog.getAttribute("aria-labelledby")).toBeTruthy()
    const englishChoice = Array.from(audioDialog.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.includes("English"),
    )!
    const closeAudioButton = audioDialog.querySelector<HTMLButtonElement>(
      'button[aria-label="Close audio menu"]',
    )!
    expect(document.activeElement).toBe(englishChoice)
    expect(englishChoice.className).toContain("focus-visible:ring-2")
    expect(englishChoice.getAttribute("aria-pressed")).toBe("true")
    expect(closeAudioButton.className).toContain("size-8")
    expect(audioButton.getAttribute("aria-expanded")).toBe("true")
    expect(audioButton.getAttribute("aria-controls")).toBe(audioDialog.id)

    await act(async () => press("Escape"))
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(audioButton)
    expect(audioButton.getAttribute("aria-expanded")).toBe("false")

    const subtitlesButton = host.querySelector<HTMLButtonElement>(
      'button[aria-label^="Subtitles"]',
    )!
    expect(subtitlesButton.getAttribute("aria-haspopup")).toBe("dialog")
    expect(subtitlesButton.getAttribute("aria-expanded")).toBe("false")
    await act(async () => press("s"))
    const subtitlesDialog = host.querySelector<HTMLElement>('[role="dialog"]')!
    expect(subtitlesDialog.querySelector('[aria-label="Subtitle languages"]')).not.toBeNull()
    expect(subtitlesDialog.querySelector('[aria-label="Subtitle settings"]')).not.toBeNull()
    for (const button of subtitlesDialog.querySelectorAll<HTMLButtonElement>("button")) {
      expect(button.className).toContain("focus-visible:ring-2")
    }
    expect(document.activeElement?.textContent).toContain("Off")
    expect((document.activeElement as HTMLButtonElement).className).toContain(
      "focus-visible:ring-2",
    )
    expect(subtitlesButton.getAttribute("aria-expanded")).toBe("true")
    expect(subtitlesButton.getAttribute("aria-controls")).toBe(subtitlesDialog.id)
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

  it("does not restore an embedded track ID from the previous source", async () => {
    expect(english.mode).toBe("showing")

    await act(async () => press("c"))
    expect(english.mode).toBe("disabled")

    const french = track("fr")
    await act(async () => {
      root.render(
        <Player
          url="https://example.test/other-source.mp4"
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
    Object.defineProperty(video, "textTracks", {
      value: Object.assign([french], { addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      configurable: true,
    })
    await act(async () => video.dispatchEvent(new Event("loadedmetadata")))

    expect(french.mode).toBe("disabled")
    await act(async () => press("c"))

    // A new source has no previous subtitle choice to restore. Let the viewer choose
    // from this source instead of treating its first embedded track as the old one.
    expect(french.mode).toBe("disabled")
    expect(host.querySelector('[role="dialog"]')).not.toBeNull()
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
    expect(host.textContent).toContain("byte ranges")
    expect(host.textContent).toContain("Retry this source")
    expect(host.textContent).toContain("Choose another source")
    expect(host.textContent).not.toContain("desktop")
  })

  it("explains unsupported browser formats without recommending another app", async () => {
    Object.defineProperty(video, "error", {
      configurable: true,
      value: { code: 4 },
    })

    await act(async () => video.dispatchEvent(new Event("error")))

    expect(host.textContent).toContain("The browser could not open this source")
    expect(host.textContent).toContain("may be unavailable or use a format this browser cannot play")
    expect(host.textContent).toContain("Choose another source")
    expect(host.textContent).not.toContain("desktop")
    expect(host.textContent).not.toContain("Open in app")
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
