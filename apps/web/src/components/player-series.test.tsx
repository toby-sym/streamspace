// @vitest-environment jsdom

import { StrictMode, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WatchProgress } from "../lib/api"
import type { Video } from "../lib/core"
import { episodeUpNext } from "../lib/queue"
import {
  NEXT_EPISODE_COUNTDOWN,
  NextEpisodePrompt,
  PlayerEpisodeDrawer,
  nextControlLabel,
  shouldShowNextEpisodePrompt,
} from "./player-series"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const episode: Video = {
  id: "series:3:1",
  season: 3,
  episode: 1,
  title: "A new beginning",
}

describe("next episode prompt", () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    Element.prototype.scrollIntoView = vi.fn()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.useRealTimers()
  })

  it("only enters the near-end window when a next episode exists", () => {
    expect(shouldShowNextEpisodePrompt(54, 100, true)).toBe(false)
    expect(shouldShowNextEpisodePrompt(55, 100, true)).toBe(true)
    expect(shouldShowNextEpisodePrompt(99, 100, false)).toBe(false)
    expect(shouldShowNextEpisodePrompt(100, 100, true)).toBe(false)
  })

  it("names the upcoming episode in the player skip control", () => {
    expect(nextControlLabel(episodeUpNext("Example", episode))).toBe(
      "Next episode: A new beginning (S3 E1)",
    )
    expect(nextControlLabel()).toBe("Next episode")
  })

  it("does not render a next episode prompt when the current episode is final", () => {
    act(() => {
      root.render(
        <NextEpisodePrompt
          position={99}
          duration={100}
          paused={false}
          autoplay
          onDismiss={vi.fn()}
          onWatchNow={vi.fn()}
        />,
      )
    })

    expect(host.querySelector("[aria-label^='Next on']")).toBeNull()
    expect(host.querySelector("button")).toBeNull()
  })

  it("cancels the countdown with a touch-sized dismiss control", () => {
    const dismiss = vi.fn()
    const watchNow = vi.fn()
    act(() => {
      root.render(
        <NextEpisodePrompt
          upNext={episodeUpNext("Example", episode)}
          position={80}
          duration={100}
          paused={false}
          autoplay
          onDismiss={dismiss}
          onWatchNow={watchNow}
        />,
      )
    })

    const dismissButton = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss next episode"]',
    )!
    expect(dismissButton.className).toContain("size-10")
    expect(dismissButton.className).toContain("focus-visible:ring-2")
    const dismissTextButton = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Dismiss",
    )!
    expect(dismissTextButton.className).toContain("min-h-10")
    act(() => dismissButton.click())
    act(() => vi.advanceTimersByTime(NEXT_EPISODE_COUNTDOWN * 1000))

    expect(dismiss).toHaveBeenCalledOnce()
    expect(watchNow).not.toHaveBeenCalled()
    expect(host.textContent).toBe("")
  })

  it("allows a manual next-episode action exactly once", () => {
    const watchNow = vi.fn()
    act(() => {
      root.render(
        <NextEpisodePrompt
          upNext={episodeUpNext("Example", episode)}
          position={80}
          duration={100}
          paused={false}
          autoplay={false}
          onDismiss={vi.fn()}
          onWatchNow={watchNow}
        />,
      )
    })

    const watchButton = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Watch now"),
    )!
    expect(watchButton.className).toContain("h-10")
    act(() => watchButton.click())
    act(() => watchButton.click())

    expect(watchNow).toHaveBeenCalledOnce()
  })

  it("counts down once and transitions when autoplay is enabled", () => {
    const watchNow = vi.fn()
    act(() => {
      root.render(
        <NextEpisodePrompt
          upNext={episodeUpNext("Example", episode)}
          position={80}
          duration={100}
          paused={false}
          autoplay
          onDismiss={vi.fn()}
          onWatchNow={watchNow}
        />,
      )
    })
    expect(host.textContent).toContain(`Watch now · ${NEXT_EPISODE_COUNTDOWN}s`)
    act(() => vi.advanceTimersByTime(NEXT_EPISODE_COUNTDOWN * 1000))
    expect(watchNow).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(5000))
    expect(watchNow).toHaveBeenCalledTimes(1)
  })

  it("counts one autoplayed episode per countdown, even under StrictMode", () => {
    localStorage.clear()
    const watchNow = vi.fn()
    act(() => {
      root.render(
        <StrictMode>
          <NextEpisodePrompt
            upNext={episodeUpNext("Example", episode)}
            position={80}
            duration={100}
            paused={false}
            autoplay
            onDismiss={vi.fn()}
            onWatchNow={watchNow}
          />
        </StrictMode>,
      )
    })
    act(() => vi.advanceTimersByTime(NEXT_EPISODE_COUNTDOWN * 1000))
    expect(watchNow).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem("conduit.autoplay-streak.v1")).toBe("1")
    localStorage.clear()
  })

  it("asks instead of counting down once the viewer may have stopped watching", () => {
    const watchNow = vi.fn()
    act(() => {
      root.render(
        <NextEpisodePrompt
          upNext={episodeUpNext("Example", episode)}
          position={80}
          duration={100}
          paused={false}
          autoplay
          askStillWatching
          onDismiss={vi.fn()}
          onWatchNow={watchNow}
        />,
      )
    })
    expect(host.textContent).toContain("Still watching?")
    expect(host.textContent).toContain("Keep watching")
    act(() => vi.advanceTimersByTime(NEXT_EPISODE_COUNTDOWN * 2000))
    expect(watchNow).not.toHaveBeenCalled()
  })

  it("keeps Watch now available without a countdown when autoplay is disabled", () => {
    const watchNow = vi.fn()
    act(() => {
      root.render(
        <NextEpisodePrompt
          upNext={episodeUpNext("Example", episode)}
          position={80}
          duration={100}
          paused={false}
          autoplay={false}
          onDismiss={vi.fn()}
          onWatchNow={watchNow}
        />,
      )
    })
    expect(host.textContent).toContain("Watch now")
    expect(host.textContent).not.toContain("15s")
    act(() => vi.advanceTimersByTime(30_000))
    expect(watchNow).not.toHaveBeenCalled()
  })

  it("does not reappear after dismissal and seeking", () => {
    const dismiss = vi.fn()
    const renderAt = (position: number) => {
      root.render(
        <NextEpisodePrompt
          upNext={episodeUpNext("Example", episode)}
          position={position}
          duration={100}
          paused={false}
          autoplay
          onDismiss={dismiss}
          onWatchNow={vi.fn()}
        />,
      )
    }
    act(() => renderAt(80))
    const dismissButton = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Dismiss",
    )
    act(() => dismissButton?.click())
    expect(dismiss).toHaveBeenCalledTimes(1)
    act(() => renderAt(20))
    act(() => renderAt(90))
    expect(host.textContent).not.toContain("Next on Example")
  })

  it("reports when seeking removes the prompt so native overlays can clear it", () => {
    const visibility = vi.fn()
    const renderAt = (position: number) => {
      root.render(
        <NextEpisodePrompt
          upNext={episodeUpNext("Example", episode)}
          position={position}
          duration={100}
          paused={false}
          autoplay={false}
          onDismiss={vi.fn()}
          onVisibilityChange={visibility}
          onWatchNow={vi.fn()}
        />,
      )
    }
    act(() => renderAt(20))
    expect(visibility).not.toHaveBeenCalled()
    act(() => renderAt(80))
    expect(visibility).toHaveBeenLastCalledWith(true)
    act(() => renderAt(20))
    expect(visibility).toHaveBeenLastCalledWith(false)
  })

  it("selecting the current episode still opens its source context", () => {
    const select = vi.fn()
    const openChange = vi.fn()
    act(() => {
      root.render(
        <PlayerEpisodeDrawer
          open
          context={{
            name: "Example",
            videos: [episode],
            progress: [],
            currentVideoId: episode.id,
          }}
          onOpenChange={openChange}
          onSelect={select}
        />,
      )
    })
    const currentEpisode = host.querySelector<HTMLButtonElement>(
      `[data-video-id="${episode.id}"]`,
    )
    act(() => currentEpisode?.click())
    expect(openChange).toHaveBeenCalledWith(false)
    expect(select).toHaveBeenCalledWith(episode)
  })

  it("makes episode progress clear in the row label and visible meter", () => {
    const partial: WatchProgress = {
      videoId: episode.id,
      mediaType: "series",
      mediaId: "show",
      name: "Example",
      season: episode.season,
      episode: episode.episode,
      positionMs: 45_000,
      durationMs: 100_000,
      watched: false,
      updatedAt: "2026-12-17T00:00:00Z",
    }
    act(() => {
      root.render(
        <PlayerEpisodeDrawer
          open
          context={{
            name: "Example",
            media: { id: "show", type: "series", name: "Example" },
            videos: [episode],
            progress: [partial],
            currentVideoId: episode.id,
          }}
          onOpenChange={vi.fn()}
          onSelect={vi.fn()}
        />,
      )
    })

    const row = host.querySelector<HTMLButtonElement>(`[data-video-id="${episode.id}"]`)
    expect(row?.textContent).toContain("45% watched")
    expect(row?.getAttribute("aria-label")).toContain("45% watched")
    const meter = row?.querySelector<HTMLElement>("[data-episode-progress]")
    expect(meter?.classList.contains("h-1")).toBe(true)
    expect(meter?.firstElementChild?.getAttribute("style")).toContain("width: 45%")
  })

  it("opens the in-page season menu and changes the episode list", () => {
    const secondSeasonEpisode: Video = {
      id: "series:4:1",
      season: 4,
      episode: 1,
      title: "A different season",
    }
    act(() => {
      root.render(
        <PlayerEpisodeDrawer
          open
          context={{
            name: "Example",
            videos: [episode, secondSeasonEpisode],
            progress: [],
            currentVideoId: episode.id,
          }}
          onOpenChange={vi.fn()}
          onSelect={vi.fn()}
        />,
      )
    })

    const seasonButton = host.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')
    expect(seasonButton).not.toBeNull()
    act(() => seasonButton?.click())

    const seasonMenu = host.querySelector('[role="listbox"]')
    expect(seasonMenu).not.toBeNull()
    const seasonOptions = host.querySelectorAll<HTMLButtonElement>('[role="option"]')
    expect(seasonOptions).toHaveLength(2)
    expect(seasonOptions[1]?.textContent).toContain("Season 4")

    act(() => seasonOptions[1]?.click())

    expect(host.querySelector('[role="listbox"]')).toBeNull()
    expect(host.textContent).toContain("A different season")
    expect(host.textContent).not.toContain("A new beginning")
  })

  it("changes seasons with centered previous and next controls", () => {
    const secondSeasonEpisode: Video = {
      id: "series:4:1",
      season: 4,
      episode: 1,
      title: "A different season",
    }
    act(() => {
      root.render(
        <PlayerEpisodeDrawer
          open
          context={{
            name: "Example",
            videos: [episode, secondSeasonEpisode],
            progress: [],
            currentVideoId: episode.id,
          }}
          onOpenChange={vi.fn()}
          onSelect={vi.fn()}
        />,
      )
    })

    const nextSeason = host.querySelector<HTMLButtonElement>('button[aria-label="Next season"]')
    expect(nextSeason?.disabled).toBe(false)
    act(() => nextSeason?.click())

    expect(host.textContent).toContain("A different season")
    expect(host.textContent).not.toContain("A new beginning")
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Previous season"]')?.disabled).toBe(false)
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Next season"]')?.disabled).toBe(true)
  })

  it("opens episode actions from a desktop context-menu event", () => {
    const onWatchAction = vi.fn().mockResolvedValue(undefined)
    const secondEpisode: Video = {
      id: "series:3:2",
      season: 3,
      episode: 2,
      title: "The next beginning",
    }
    act(() => {
      root.render(
        <PlayerEpisodeDrawer
          open
          context={{
            name: "Example",
            media: { type: "series", id: "example", name: "Example" },
            videos: [episode, secondEpisode],
            progress: [],
            currentVideoId: secondEpisode.id,
            onWatchAction,
          }}
          onOpenChange={vi.fn()}
          onSelect={vi.fn()}
        />,
      )
    })

    const currentEpisode = host.querySelector<HTMLButtonElement>(
      `[data-video-id="${secondEpisode.id}"]`,
    )
    act(() => {
      currentEpisode?.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        clientX: 120,
        clientY: 120,
      }))
    })

    expect(document.body.querySelector("[data-episode-context-menu]")).not.toBeNull()
    const markSeason = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((button) => button.textContent?.includes("Mark season as watched"))
    expect(markSeason).toBeDefined()
    act(() => markSeason?.click())
    expect(onWatchAction).toHaveBeenCalledWith([episode, secondEpisode], true)
  })

  it("closes the open episode drawer when a pointer gesture starts outside it", () => {
    const openChange = vi.fn()
    act(() => {
      root.render(
        <PlayerEpisodeDrawer
          open
          context={{
            name: "Example",
            videos: [episode],
            progress: [],
            currentVideoId: episode.id,
          }}
          onOpenChange={openChange}
          onSelect={vi.fn()}
        />,
      )
    })

    act(() => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    })

    expect(openChange).toHaveBeenCalledOnce()
    expect(openChange).toHaveBeenCalledWith(false)
  })

  it("keeps the episode drawer open when interacting inside it", () => {
    const openChange = vi.fn()
    act(() => {
      root.render(
        <PlayerEpisodeDrawer
          open
          context={{
            name: "Example",
            videos: [episode],
            progress: [],
            currentVideoId: episode.id,
          }}
          onOpenChange={openChange}
          onSelect={vi.fn()}
        />,
      )
    })
    const drawer = host.querySelector("[data-player-episode-drawer]")

    act(() => {
      drawer?.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    })

    expect(openChange).not.toHaveBeenCalled()
  })

  it("keeps the closed drawer handle geometry and shadow stable on hover", () => {
    act(() => {
      root.render(
        <PlayerEpisodeDrawer
          open={false}
          context={{
            name: "Example",
            videos: [episode],
            progress: [],
            currentVideoId: episode.id,
          }}
          onOpenChange={vi.fn()}
          onSelect={vi.fn()}
        />,
      )
    })
    const handle = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Open episode list"]',
    )
    expect(handle?.className).not.toContain("shadow")
    expect(handle?.className).not.toContain("transition")
    expect(handle?.className).not.toContain("hover:w-")
  })

  it("hides the closed drawer handle with the player controls", () => {
    act(() => {
      root.render(
        <PlayerEpisodeDrawer
          open={false}
          handleVisible={false}
          context={{
            name: "Example",
            videos: [episode],
            progress: [],
            currentVideoId: episode.id,
          }}
          onOpenChange={vi.fn()}
          onSelect={vi.fn()}
        />,
      )
    })
    const handle = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Open episode list"]',
    )
    expect(handle?.className).toContain("invisible")
    expect(handle?.className).toContain("pointer-events-none")
  })
})
