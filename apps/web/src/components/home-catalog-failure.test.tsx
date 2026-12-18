// @vitest-environment jsdom

import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HomeCatalogFailure } from "./home-catalog-failure"

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true

describe("Home catalog failure recovery", () => {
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

  it("offers retry, shows the pending state, then returns to the loaded view", async () => {
    let finishRetry: (() => void) | undefined
    const onManageAddons = vi.fn()
    function Harness() {
      const [retrying, setRetrying] = useState(false)
      const [failed, setFailed] = useState(true)
      if (!failed) return <p>Catalog shelves loaded</p>
      return (
        <HomeCatalogFailure
          count={2}
          firstError="Synthetic source unavailable"
          retrying={retrying}
          onRetry={() => {
            setRetrying(true)
            void new Promise<void>((resolve) => {
              finishRetry = resolve
            }).then(() => {
              setRetrying(false)
              setFailed(false)
            })
          }}
          onManageAddons={onManageAddons}
        />
      )
    }

    await act(async () => root.render(<Harness />))
    expect(host.textContent).toContain("2 catalog requests couldn't load.")
    expect(host.querySelector('[role="status"]')).not.toBeNull()
    expect(host.querySelector("details")?.textContent).toContain("Synthetic source unavailable")

    const retry = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Retry catalogs",
    )
    expect(retry).toBeDefined()
    await act(async () => retry?.click())
    const pendingRetry = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Retrying…",
    )
    expect(pendingRetry?.disabled).toBe(true)

    await act(async () => {
      finishRetry?.()
      await Promise.resolve()
    })
    expect(host.textContent).toContain("Catalog shelves loaded")
    expect(onManageAddons).not.toHaveBeenCalled()
  })
})
