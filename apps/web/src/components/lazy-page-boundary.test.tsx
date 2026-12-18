// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { LazyPageBoundary } from "./lazy-page-boundary"

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement | undefined
let root: Root | undefined

afterEach(() => {
  if (root) act(() => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  vi.restoreAllMocks()
})

function FailedPage(): ReactNode {
  throw new Error("synthetic deferred page failure")
}

it("keeps a clear reload action when a deferred page fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  const onReload = vi.fn()

  await act(async () => {
    root?.render(
      <LazyPageBoundary pageName="Settings" onReload={onReload}>
        <FailedPage />
      </LazyPageBoundary>,
    )
  })

  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Settings couldn’t be loaded",
  )
  expect(host.textContent).toContain("Reload Streamspace")
  await act(async () => {
    host?.querySelector("button")?.click()
  })
  expect(onReload).toHaveBeenCalledOnce()
})
