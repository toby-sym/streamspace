// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { PosterArtwork } from "./poster-artwork"
import { VirtualPosterGrid } from "./virtual-poster-grid"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const fixture = Array.from({ length: 1_200 }, (_, index) => ({
  id: `catalog-title-${index}`,
  name: `Synthetic title ${index}`,
  poster: index % 7 === 0 ? undefined : `/fixture/poster-${index}.jpg`,
}))
const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")

describe("VirtualPosterGrid with a large phone catalog", () => {
  let root: Root
  let host: HTMLDivElement
  let viewport: HTMLDivElement
  const originalWidth = window.innerWidth

  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 })
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get() {
        if (this.hasAttribute("data-index")) return 270
        return originalOffsetHeight?.get?.call(this) ?? 0
      },
    })
    viewport = document.createElement("div")
    viewport.id = "app-scroll-viewport"
    Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 640 })
    Object.defineProperty(viewport, "clientWidth", { configurable: true, value: 320 })
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 200_000 })
    viewport.getBoundingClientRect = () => ({
      x: 0, y: 0, top: 0, right: 320, bottom: 640, left: 0, width: 320, height: 640,
      toJSON: () => ({}),
    })
    host = document.createElement("div")
    viewport.append(host)
    document.body.append(viewport)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    viewport.remove()
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", originalOffsetHeight!)
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth })
  })

  it("renders the first rows immediately and bounds mounted cards while scrolling", async () => {
    const startedAt = performance.now()
    await act(async () => {
      root.render(
        <VirtualPosterGrid
          items={fixture}
          itemKey={(item) => item.id}
          renderItem={(item) => (
            <article data-catalog-title={item.id}>
              <div className="aspect-[2/3]">
                <PosterArtwork src={item.poster} />
              </div>
              <p>{item.name}</p>
            </article>
          )}
        />,
      )
    })
    const initialRenderMs = performance.now() - startedAt
    const firstRowWasImmediate = Boolean(host.querySelector('[data-catalog-title="catalog-title-0"]'))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    const initialCards = host.querySelectorAll("[data-catalog-title]")
    const initialImages = host.querySelectorAll('img[loading="lazy"][decoding="async"]')
    console.info(
      `Synthetic catalog after poster fallback: 1,200 titles; ${initialCards.length} mounted cards; ` +
        `${initialImages.length} lazy posters; first render ${initialRenderMs.toFixed(1)}ms`,
    )
    expect(initialCards.length).toBeGreaterThan(0)
    expect(initialCards.length).toBeLessThan(30)
    expect(firstRowWasImmediate).toBe(true)
    expect(initialCards[0]?.getAttribute("data-catalog-title")).toBe("catalog-title-0")
    expect(initialImages.length).toBeLessThan(initialCards.length)
    expect(host.querySelectorAll('[aria-hidden="true"]').length).toBeGreaterThan(0)

    await act(async () => {
      viewport.scrollTop = 3_000
      viewport.dispatchEvent(new Event("scroll"))
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    const scrolledCards = [...host.querySelectorAll<HTMLElement>("[data-catalog-title]")]
    console.info(`Synthetic catalog scroll: ${scrolledCards.length} mounted cards`)
    expect(scrolledCards.length).toBeLessThan(30)
    expect(scrolledCards.some((card) => card.dataset.catalogTitle !== "catalog-title-0")).toBe(true)
  })
})
