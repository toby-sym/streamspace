// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { PosterArtwork } from "./poster-artwork"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

describe("PosterArtwork", () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("reserves the poster ratio, lazy-loads artwork, and falls back after an image error", async () => {
    await act(async () => {
      root.render(
        <div className="aspect-[2/3]">
          <PosterArtwork src="/fixture/broken-poster.jpg" />
        </div>,
      )
    })
    const image = host.querySelector<HTMLImageElement>("img")
    expect(image?.getAttribute("loading")).toBe("lazy")
    expect(image?.getAttribute("decoding")).toBe("async")
    expect(image?.getAttribute("width")).toBe("300")
    expect(image?.getAttribute("height")).toBe("450")

    await act(async () => image?.dispatchEvent(new Event("error")))
    expect(host.querySelector("img")).toBeNull()
    expect(host.querySelector('[aria-hidden="true"]')).toBeTruthy()

    await act(async () => {
      root.render(
        <div className="aspect-[2/3]">
          <PosterArtwork src="/fixture/recovered-poster.jpg" />
        </div>,
      )
    })
    expect(host.querySelector("img")?.getAttribute("src")).toBe("/fixture/recovered-poster.jpg")
  })

  it("shows the same placeholder when an add-on supplies no artwork", async () => {
    await act(async () => root.render(<PosterArtwork />))
    expect(host.querySelector("img")).toBeNull()
    expect(host.querySelector('[aria-hidden="true"]')).toBeTruthy()
  })
})
