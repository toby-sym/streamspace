// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { Profile } from "../lib/api"
import { SettingsView } from "./settings-view"

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true

describe("profile transfer guidance", () => {
  let host: HTMLDivElement
  let root: Root
  let queryClient: QueryClient

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  })

  afterEach(() => {
    act(() => root.unmount())
    queryClient.clear()
    host.remove()
  })

  it("shows where to transfer data and explains merge, replace, and export privacy", async () => {
    const profile: Profile = { id: "test-profile", name: "Test profile", isKids: false }
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <SettingsView
            profile={profile}
            profiles={[profile]}
            addons={[]}
            householdId="test-household"
            onSelectProfile={() => {}}
            onNavigate={() => {}}
            onSignedOut={() => {}}
          />
        </QueryClientProvider>,
      ),
    )

    const dataNavigation = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Your data"),
    )
    expect(dataNavigation).toBeDefined()
    await act(async () => dataNavigation?.click())
    expect(dataNavigation?.getAttribute("aria-current")).toBe("page")
    expect(host.textContent).toContain("Your data")
    expect(host.textContent).toContain("Export profile")
    expect(host.textContent).toContain("Choose a compatible profile export")
    expect(host.textContent).toContain("Saved source keys can contain stream URLs")
    expect(host.textContent).toContain("Merge adds and updates matching entries from the archive")
    expect(host.textContent).toContain("Replace clears this profile's library, history, and add-ons")
    expect(host.textContent).toContain("accounts and other profiles stay separate")
  })
})
