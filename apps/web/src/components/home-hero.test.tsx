// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HomeHero } from "./home-hero"

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true

describe("Home hero", () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("prioritizes the active profile's Continue Watching and keeps discovery available", async () => {
    const onContinueWatching = vi.fn()
    const onDiscover = vi.fn()
    const onManageAddons = vi.fn()
    await act(async () =>
      root.render(
        <HomeHero
          profileName="Alex"
          hasProgress
          hasAddons
          addonsLoaded
          onContinueWatching={onContinueWatching}
          onDiscover={onDiscover}
          onManageAddons={onManageAddons}
        />,
      ),
    )

    expect(host.querySelector("h1")?.textContent).toBe("Welcome back, Alex")
    const buttons = [...host.querySelectorAll<HTMLButtonElement>("button")]
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      "Continue Watching",
      "Streaming",
    ])
    buttons[0]?.focus()
    expect(document.activeElement).toBe(buttons[0])
    await act(async () => buttons[0]?.click())
    await act(async () => buttons[1]?.click())
    expect(onContinueWatching).toHaveBeenCalledOnce()
    expect(onDiscover).toHaveBeenCalledOnce()
    expect(onManageAddons).not.toHaveBeenCalled()
  })

  it("directs a profile with no add-ons to setup without a dead-end secondary action", async () => {
    const onManageAddons = vi.fn()
    await act(async () =>
      root.render(
        <HomeHero
          profileName="Alex"
          hasProgress={false}
          hasAddons={false}
          addonsLoaded
          onContinueWatching={() => {}}
          onDiscover={() => {}}
          onManageAddons={onManageAddons}
        />,
      ),
    )

    const buttons = [...host.querySelectorAll<HTMLButtonElement>("button")]
    expect(buttons).toHaveLength(1)
    expect(buttons[0]?.textContent?.trim()).toBe("Add your first add-on")
    await act(async () => buttons[0]?.click())
    expect(onManageAddons).toHaveBeenCalledOnce()
  })
})
