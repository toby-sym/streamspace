// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { InstalledAddon, Profile } from "../lib/api"
import { AddonsView } from "./addons-view"

;(
  globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT: boolean
  }
).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  loadManifest: vi.fn(),
}))

vi.mock("../lib/api", async (original) => ({
  ...(await original<object>()),
  api: mocks.api,
}))

vi.mock("../lib/core", () => ({ loadManifest: mocks.loadManifest }))

const profile: Profile = {
  id: "profile",
  name: "Alex",
  isKids: false,
}

const addons: InstalledAddon[] = [
  {
    id: "addon",
    manifestId: "addon",
    manifestUrl: "https://addon.example/manifest.json",
    position: 0,
    enabled: true,
    manifest: {
      id: "addon",
      version: "1",
      name: "Sample Add-on",
      description: "A test add-on",
      resources: ["catalog", { name: "stream", types: ["movie", "series"] }],
      types: ["movie", "series"],
      catalogs: [
        { id: "popular", type: "movie", name: "Popular" },
        {
          id: "search",
          type: "movie",
          name: "Search",
          extra: [{ name: "search", isRequired: true }],
        },
      ],
    },
  },
]

describe("AddonsView", () => {
  let root: Root
  let host: HTMLDivElement
  let client: QueryClient

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    client.clear()
    host.remove()
    vi.restoreAllMocks()
    mocks.api.mockReset()
    mocks.loadManifest.mockReset()
  })

  async function render({
    activeProfile = profile,
    installedAddons = addons,
    addonsLoading = false,
    addonsError = false,
    addonsRefreshing = false,
    onRefresh = () => {},
  }: {
    activeProfile?: Profile
    installedAddons?: InstalledAddon[]
    addonsLoading?: boolean
    addonsError?: boolean
    addonsRefreshing?: boolean
    onRefresh?: () => void
  } = {}) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <AddonsView
            profile={activeProfile}
            addons={installedAddons}
            onRefresh={onRefresh}
            addonsLoading={addonsLoading}
            addonsError={addonsError}
            addonsRefreshing={addonsRefreshing}
          />
        </QueryClientProvider>,
      )
    })
  }

  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  }

  function toggle(): HTMLButtonElement {
    const element = host.querySelector<HTMLButtonElement>('[role="switch"]')
    if (!element) throw new Error("Could not find add-on toggle")
    return element
  }

  function uninstall(): HTMLButtonElement {
    const element = host.querySelector<HTMLButtonElement>('[title="Uninstall Sample Add-on"]')
    if (!element) throw new Error("Could not find uninstall button")
    return element
  }

  it("shows an accessible update error and clears it after a successful retry", async () => {
    mocks.api
      .mockRejectedValueOnce(
        new Error("Server unavailable for https://fixture.invalid/private/manifest.json?token=local"),
      )
      .mockResolvedValueOnce(undefined)

    await render()

    await act(async () => toggle().click())
    await settle()

    const alert = host.querySelector<HTMLElement>('[role="alert"]')

    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain("Could not save add-on changes")
    expect(alert?.textContent).not.toContain("fixture.invalid")
    expect(alert?.textContent).not.toContain("local")

    await act(async () => toggle().click())
    await settle()

    expect(mocks.api).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Disabled Sample Add-on for Alex",
    )
  })

  it("gives CORS guidance for a failed manifest request without echoing its URL", async () => {
    mocks.loadManifest.mockRejectedValueOnce(
      new TypeError("Failed to fetch https://addon.example/manifest.json"),
    )

    await render()
    const form = host.querySelector("form")
    const input = host.querySelector<HTMLInputElement>('[name="manifestUrl"]')
    if (!form || !input) throw new Error("Could not find manifest form")
    input.value = "https://addon.example/manifest.json"

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    await settle()

    const alert = host.querySelector<HTMLElement>('[role="alert"]')
    expect(alert?.textContent).toContain("HTTPS")
    expect(alert?.textContent).toContain("CORS")
    expect(alert?.textContent).not.toContain("addon.example")
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it("explains an invalid manifest without echoing the local URL", async () => {
    mocks.loadManifest.mockRejectedValueOnce(new Error("empty manifest version"))

    await render({ installedAddons: [] })
    const form = host.querySelector("form")
    const input = host.querySelector<HTMLInputElement>('[name="manifestUrl"]')
    if (!form || !input) throw new Error("Could not find manifest form")
    input.value = "http://fixture.invalid/invalid-manifest.json?fixture=local"

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    await settle()

    const alert = host.querySelector<HTMLElement>('[role="alert"]')
    expect(alert?.textContent).toContain("not a valid Stremio-compatible manifest")
    expect(alert?.textContent).not.toContain("fixture.invalid")
    expect(alert?.textContent).not.toContain("fixture=local")
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it("normalizes and installs a Stremio URL, then confirms success", async () => {
    mocks.loadManifest.mockResolvedValueOnce(addons[0]!.manifest)
    mocks.api.mockResolvedValueOnce(undefined)

    await render()
    const form = host.querySelector("form")
    const input = host.querySelector<HTMLInputElement>('[name="manifestUrl"]')
    expect(host.querySelector('label[for="addon-manifest-url"]')?.textContent).toBe("Manifest URL")
    if (!form || !input) throw new Error("Could not find manifest form")
    input.value = "stremio://fixture.invalid/manifest.json"

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    await settle()

    expect(mocks.loadManifest).toHaveBeenCalledWith("https://fixture.invalid/manifest.json")
    expect(mocks.api).toHaveBeenCalledWith(
      "/v1/profiles/profile/addons",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          manifestUrl: "https://fixture.invalid/manifest.json",
          manifest: addons[0]!.manifest,
        }),
      }),
    )
    expect(host.querySelector("output")?.textContent).toContain("Add-on installed")
    expect(input.value).toBe("")
  })

  it("identifies an already installed manifest when it is refreshed", async () => {
    mocks.loadManifest.mockResolvedValueOnce(addons[0]!.manifest)
    mocks.api.mockResolvedValueOnce(undefined)

    await render()
    const form = host.querySelector("form")
    const input = host.querySelector<HTMLInputElement>('[name="manifestUrl"]')
    if (!form || !input) throw new Error("Could not find manifest form")
    input.value = "stremio://addon.example/manifest.json#ignored-fragment"

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    await settle()

    const feedback = host.querySelector("output")?.textContent ?? ""
    expect(feedback).toContain("already installed for Alex")
    expect(feedback).toContain("manifest was refreshed")
    expect(feedback).not.toContain("addon.example")
    expect(host.querySelectorAll('[aria-label="Manifest-declared capabilities"]')).toHaveLength(1)
    expect(mocks.loadManifest).toHaveBeenCalledWith(
      "https://addon.example/manifest.json#ignored-fragment",
    )
  })

  it("keeps a failed transient manifest install retryable", async () => {
    mocks.loadManifest
      .mockRejectedValueOnce(new Error("add-on returned HTTP 503"))
      .mockResolvedValueOnce(addons[0]!.manifest)
    mocks.api.mockResolvedValueOnce(undefined)

    await render({ installedAddons: [] })
    const form = host.querySelector("form")
    const input = host.querySelector<HTMLInputElement>('[name="manifestUrl"]')
    if (!form || !input) throw new Error("Could not find manifest form")
    input.value = "http://fixture.invalid/transient-manifest.json"

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    await settle()

    const alert = host.querySelector<HTMLElement>('[role="alert"]')
    expect(alert?.textContent).toContain("HTTP 503")
    expect(alert?.textContent).not.toContain("fixture.invalid")
    expect(mocks.api).not.toHaveBeenCalled()

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    await settle()

    expect(host.querySelector("output")?.textContent).toContain("Add-on installed")
    expect(mocks.loadManifest).toHaveBeenCalledTimes(2)
    expect(mocks.api).toHaveBeenCalledTimes(1)
  })

  it("explains generic add-on and direct browser source requirements", async () => {
    await render()

    expect(host.textContent).toContain("Stremio-compatible HTTPS manifest")
    expect(host.textContent).toContain("Browser playback needs CORS access and supported codecs")
    expect(host.textContent).toContain("byte-range support enables seeking")
    expect(host.textContent).toContain("2 catalogs")
    expect(host.textContent).toContain("Playback · Movies, Series")
    expect(host.textContent).toContain("Enabled")
    expect(host.textContent).toContain("Alex's profile")
    expect(host.textContent).not.toContain("Pengu")
  })

  it("shows loading instead of an empty state before the profile add-ons arrive", async () => {
    await render({ installedAddons: [], addonsLoading: true })

    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Loading installed add-ons",
    )
    expect(host.textContent).not.toContain("No add-ons installed yet.")
    const loadingButton = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Loading"),
    )
    expect(loadingButton?.disabled).toBe(true)
  })

  it("offers a safe retry for a failed add-on request without claiming the list is empty", async () => {
    const onRefresh = vi.fn()
    await render({ installedAddons: [], addonsError: true, onRefresh })

    const alert = host.querySelector<HTMLElement>('[role="alert"]')
    const retry = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Retry"),
    )

    expect(alert?.textContent).toContain("Couldn’t load this profile’s add-ons")
    expect(host.textContent).not.toContain("No add-ons installed yet.")
    expect(retry).toBeDefined()
    expect(retry?.disabled).toBe(false)

    await act(async () => retry?.click())
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it("keeps cached add-ons visible when a refresh fails", async () => {
    await render({ addonsError: true })

    expect(host.textContent).toContain("Couldn’t load this profile’s add-ons")
    expect(host.textContent).toContain("Sample Add-on")
    expect(host.textContent).not.toContain("No add-ons installed yet.")
  })

  it("prevents duplicate updates while an update is pending", async () => {
    let resolveUpdate!: () => void

    mocks.api.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveUpdate = resolve
      }),
    )

    await render()

    toggle().focus()
    await act(async () => toggle().click())
    await settle()

    expect(toggle().disabled).toBe(false)
    expect(toggle().getAttribute("aria-disabled")).toBe("true")
    expect(document.activeElement).toBe(toggle())

    toggle().click()

    expect(mocks.api).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveUpdate()
    })
    await settle()
  })

  it("shows an accessible removal error and clears it after a successful retry", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true)

    mocks.api
      .mockRejectedValueOnce(new Error("Could not uninstall add-on"))
      .mockResolvedValueOnce(undefined)

    await render()

    await act(async () => uninstall().click())
    await settle()

    const alert = host.querySelector<HTMLElement>('[role="alert"]')

    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain("Could not uninstall this add-on")

    await act(async () => uninstall().click())
    await settle()

    expect(mocks.api).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Removed Sample Add-on from this profile",
    )
  })

  it("replaces a stale removal error once a later update succeeds", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true)

    mocks.api
      .mockRejectedValueOnce(new Error("Server unavailable"))
      .mockResolvedValueOnce(undefined)

    await render()

    await act(async () => uninstall().click())
    await settle()

    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not uninstall this add-on. Check your connection and retry.",
    )

    await act(async () => toggle().click())
    await settle()

    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it("prevents duplicate removals while a removal is pending", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true)

    let resolveRemoval!: () => void

    mocks.api.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveRemoval = resolve
      }),
    )

    await render()

    uninstall().focus()
    await act(async () => uninstall().click())
    await settle()

    expect(uninstall().disabled).toBe(false)
    expect(uninstall().getAttribute("aria-disabled")).toBe("true")
    expect(document.activeElement).toBe(uninstall())

    uninstall().click()

    expect(mocks.api).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveRemoval()
    })
    await settle()
  })

  it("keeps a pending change and its completion notice with the original profile", async () => {
    const secondProfile = { ...profile, id: "second-profile", name: "Jamie" }
    const invalidate = vi.spyOn(client, "invalidateQueries")
    let finishUpdate!: () => void
    mocks.api.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishUpdate = resolve
      }),
    )

    await render()
    await act(async () => toggle().click())
    await settle()
    expect(mocks.api).toHaveBeenCalledWith(
      "/v1/profiles/profile/addons/addon",
      expect.objectContaining({ method: "PATCH" }),
    )
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Saving add-on changes",
    )

    await render({ activeProfile: secondProfile, installedAddons: [] })
    expect(host.textContent).toContain("Jamie's profile")
    expect(host.textContent).toContain("No add-ons installed for Jamie.")
    expect(host.querySelector('[role="status"]')).toBeNull()
    expect(host.querySelector('[role="alert"]')).toBeNull()

    await act(async () => finishUpdate())
    await settle()

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["addons", "profile"] })
    expect(host.querySelector('[role="status"]')).toBeNull()
    expect(host.querySelector('[role="alert"]')).toBeNull()

    await render()
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Disabled Sample Add-on for Alex",
    )
  })

  it("does not show one profile's change error inside another profile", async () => {
    const secondProfile = { ...profile, id: "second-profile", name: "Jamie" }
    mocks.api.mockRejectedValueOnce(
      new Error("Failed request at https://fixture.invalid/private/manifest.json?token=local"),
    )

    await render()
    await act(async () => toggle().click())
    await settle()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not save add-on changes",
    )
    expect(host.querySelector('[role="alert"]')?.textContent).not.toContain("fixture.invalid")

    await render({ activeProfile: secondProfile, installedAddons: [] })
    expect(host.querySelector('[role="alert"]')).toBeNull()

    await render()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not save add-on changes",
    )
    expect(host.querySelector('[role="alert"]')?.textContent).not.toContain("local")
  })
})
