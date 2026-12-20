// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AppSidebar, type AppSection } from "./app-sidebar"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

describe("AppSidebar", () => {
  let host: HTMLDivElement
  let root: Root
  const originalWidth = window.innerWidth

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
  })

  it.each([320, 390])("keeps labeled library and history shortcuts at %i px", (width) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
    act(() => {
      root.render(<AppSidebar active="library" onNavigate={vi.fn()} />)
    })

    const nav = host.querySelector('nav[aria-label="Main navigation"]')!
    for (const [section, label] of [
      ["library", "Library"],
      ["continue", "Continue"],
      ["history", "History"],
      ["requests", "Requests"],
    ]) {
      const button = nav.querySelector<HTMLButtonElement>(`[data-section="${section}"]`)
      expect(button).not.toBeNull()
      expect(button?.className).toContain("size-11")
      const visibleLabel = [...(button?.querySelectorAll("span") ?? [])].find((span) =>
        span.className.includes("md:hidden"),
      )
      expect(visibleLabel?.textContent).toBe(label)
      expect(visibleLabel?.className).toContain("text-[10px]")
      const tooltip = [...(button?.querySelectorAll("span") ?? [])].find((span) =>
        span.className.includes("pointer-events-none"),
      )
      expect(tooltip?.className).toContain("hidden")
      expect(tooltip?.className).toContain("md:block")
    }
    expect(nav.querySelector('[data-section="library"]')?.getAttribute("aria-current")).toBe("page")
  })

  it("moves focus to history and navigates from its labeled target", () => {
    const onNavigate = vi.fn<(section: AppSection) => void>()
    act(() => {
      root.render(<AppSidebar active="continue" onNavigate={onNavigate} />)
    })

    const history = host.querySelector<HTMLButtonElement>('[data-section="history"]')!
    history.focus()
    expect(document.activeElement).toBe(history)
    expect(history.className).toContain("focus-visible:ring-2")
    history.click()
    expect(onNavigate).toHaveBeenCalledWith("history")
  })
})
