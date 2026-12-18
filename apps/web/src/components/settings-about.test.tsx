// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { Profile } from "../lib/api"
import { SettingsView } from "./settings-view"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const profile: Profile = { id: "profile", name: "Alex", isKids: false }

describe("Streamspace about settings", () => {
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

  it("shows the Streamspace identity, attribution, and truthful development version", () => {
    act(() =>
      root.render(
        <SettingsView
          profile={profile}
          profiles={[profile]}
          addons={[]}
          householdId="household"
          initialPage="about"
          onSelectProfile={() => {}}
          onNavigate={() => {}}
          onSignedOut={() => {}}
        />,
      ),
    )

    expect(host.textContent).toContain("About Streamspace")
    expect(host.textContent).toContain("Streamspace is a fork of Conduit")
    expect(host.textContent).toContain("ApplicationStreamspace")
    expect(host.textContent).toContain("VersionDevelopment build")
    expect(host.querySelector('a[href="https://github.com/toby-sym/streamspace"]')).not.toBeNull()
    expect(
      host.querySelector('a[href="https://github.com/davidvanderklay/conduit"]'),
    ).not.toBeNull()
    expect(
      host.querySelector(
        'a[href="https://github.com/toby-sym/streamspace/blob/main/THIRD_PARTY_NOTICES.md"]',
      ),
    ).not.toBeNull()
  })
})
