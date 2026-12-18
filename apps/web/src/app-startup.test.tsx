// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { App } from "./app"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const session = vi.hoisted(() => ({
  current: {
    data: undefined as undefined | { user: { id: string; email: string; role?: string } },
    error: null,
    isPending: true,
    isRefetching: false,
    refetch: vi.fn(),
  },
}))

const desktop = vi.hoisted(() => ({
  isDesktop: vi.fn(() => true),
  nativeFullscreen: vi.fn(async () => false),
  onNativeFullscreenChange: vi.fn(async () => () => undefined),
  toggleNativeFullscreen: vi.fn(async () => false),
}))

const serverRequest = vi.hoisted(() =>
  vi.fn((_path?: string): Promise<unknown> => new Promise(() => undefined)),
)

vi.mock("./lib/auth", () => ({
  API_URL: "https://conduit.example",
  DESKTOP_SESSION_TOKEN: undefined,
  authClient: {
    useSession: () => session.current,
  },
}))

vi.mock("./lib/desktop", () => desktop)

vi.mock("./lib/api", async () => {
  const actual = await vi.importActual<typeof import("./lib/api")>("./lib/api")
  return { ...actual, api: serverRequest }
})

describe("desktop startup", () => {
  let host: HTMLDivElement
  let root: Root
  let queryClient: QueryClient

  beforeEach(() => {
    desktop.isDesktop.mockReturnValue(true)
    window.history.replaceState({}, "", "/")
    session.current = {
      data: undefined,
      error: null,
      isPending: true,
      isRefetching: false,
      refetch: vi.fn(),
    }
    serverRequest.mockImplementation(() => new Promise<never>(() => undefined))
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  })

  afterEach(() => {
    act(() => root.unmount())
    queryClient.clear()
    host.remove()
    window.history.replaceState({}, "", "/")
    vi.clearAllMocks()
  })

  it("shows the login screen while the desktop session request is pending", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>,
      )
    })

    expect(host.textContent).toContain("Welcome back")
    expect(host.textContent).toContain("Waking server…")
    expect(host.textContent).not.toContain("Starting Streamspace…")
    expect(
      document.querySelector<HTMLInputElement>('input[placeholder="you@example.com"]')?.disabled,
    ).toBe(true)
    expect(
      document.querySelector<HTMLInputElement>('input[placeholder="Enter your password"]')
        ?.disabled,
    ).toBe(true)
    expect(button("Sign in").disabled).toBe(true)
  })

  it("lets a browser user check again while session startup is still pending", async () => {
    const refetch = vi.fn()
    desktop.isDesktop.mockReturnValue(false)
    session.current = {
      data: undefined,
      error: null,
      isPending: true,
      isRefetching: false,
      refetch,
    }

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>,
      )
    })

    expect(host.querySelector('[role="status"]')?.textContent).toContain("Starting Streamspace")
    await act(async () => button("Check again").click())
    expect(refetch).toHaveBeenCalledOnce()
  })

  it("keeps a watch-party invite in the browser instead of prompting an app handoff", async () => {
    desktop.isDesktop.mockReturnValue(false)
    session.current = {
      data: undefined,
      error: null,
      isPending: false,
      isRefetching: false,
      refetch: vi.fn(),
    }
    window.history.replaceState({}, "", "/party/synthetic-invite-token")

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>,
      )
    })

    expect(host.textContent).not.toContain("Open in app")
    expect(host.querySelector('a[href^="conduit:"]')).toBeNull()
  })

  it("recovers from a household bootstrap failure and restores primary navigation", async () => {
    session.current = {
      data: { user: { id: "owner", email: "owner@example.test", role: "owner" } },
      error: null,
      isPending: false,
      isRefetching: false,
      refetch: vi.fn(),
    }
    localStorage.clear()
    window.history.replaceState({}, "", "/")
    let bootstrapCalls = 0
    serverRequest.mockImplementation(async (path) => {
      if (path === "/v1/bootstrap") {
        bootstrapCalls += 1
        if (bootstrapCalls === 1) throw new Error("Temporary connection failure")
        return {
          households: [
            {
              id: "house",
              profiles: [{ id: "profile", name: "Alex", isKids: false }],
            },
          ],
        }
      }
      if (path?.endsWith("/addons")) return { addons: [] }
      if (path?.includes("/progress/")) return { item: null }
      return { items: [] }
    })

    const settle = () => new Promise((resolve) => setTimeout(resolve, 100))
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>,
      )
    })
    await act(settle)

    expect(serverRequest.mock.calls.map(([path]) => path)).toContain("/v1/bootstrap")
    expect(bootstrapCalls).toBe(1)
    expect(host.textContent).toContain("Could not connect to the Streamspace server.")
    await act(async () => {
      await button("Try again").click()
    })
    await act(settle)

    expect(bootstrapCalls).toBe(2)
    const libraryNav = host.querySelector<HTMLButtonElement>('[data-section="library"]')
    expect(libraryNav).not.toBeNull()
    await act(async () => {
      libraryNav?.click()
    })
    await act(settle)
    expect(libraryNav?.getAttribute("aria-current")).toBe("page")
    expect(host.textContent).toContain("Nothing saved yet")
    localStorage.clear()
  })

  it("explains owner setup and keeps the setup token masked", async () => {
    session.current = {
      data: undefined,
      error: null,
      isPending: false,
      isRefetching: false,
      refetch: vi.fn(),
    }
    serverRequest.mockImplementation(async (path) => {
      if (path === "/v1/auth/config") {
        return {
          needsOwner: true,
          localRegistration: true,
          bootstrapMode: "setup-token",
          oidc: { enabled: false },
        }
      }
      return new Promise<never>(() => undefined)
    })

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>,
      )
    })
    await act(async () => new Promise((resolve) => setTimeout(resolve, 25)))

    expect(host.textContent).toContain("Welcome back")
    const setup = button("Set up Streamspace")
    setup.focus()
    expect(document.activeElement).toBe(setup)
    await act(async () => setup.click())

    expect(host.querySelector("h1")?.textContent).toBe("Set up Streamspace")
    expect(host.textContent).toContain(
      "Create the first owner account for this Streamspace server.",
    )
    const token = host.querySelector<HTMLInputElement>("#auth-bootstrap-token")
    expect(token?.type).toBe("password")
    expect(host.querySelector('label[for="auth-bootstrap-token"]')?.textContent).toBe("Setup token")
  })

  it("labels the first household fields and keeps the primary action keyboard reachable", async () => {
    session.current = {
      data: { user: { id: "first-owner", email: "owner@example.test", role: "owner" } },
      error: null,
      isPending: false,
      isRefetching: false,
      refetch: vi.fn(),
    }
    serverRequest.mockImplementation(async (path) => {
      if (path === "/v1/bootstrap") return { households: [] }
      return new Promise<never>(() => undefined)
    })

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>,
      )
    })
    await act(async () => new Promise((resolve) => setTimeout(resolve, 25)))

    expect(host.querySelector("h1")?.textContent, host.textContent).toBe("Create your household")
    expect(host.querySelector('label[for="household-name"]')?.textContent).toBe("Household name")
    expect(host.querySelector('label[for="first-profile-name"]')?.textContent).toBe(
      "First profile name",
    )
    const form = host.querySelector("form")!
    expect(
      [...form.querySelectorAll("input, button")].map((field) => field.id || field.textContent),
    ).toEqual(["household-name", "first-profile-name", "Create household"])
    const submit = button("Create household")
    submit.focus()
    expect(document.activeElement).toBe(submit)
    expect(submit.className).toContain("w-full")
  })
})

function button(label: string): HTMLButtonElement {
  const match = [...document.querySelectorAll("button")].find((candidate) =>
    candidate.textContent?.includes(label),
  )
  if (!(match instanceof HTMLButtonElement)) {
    throw new Error(`Could not find button "${label}" in: ${document.body.textContent}`)
  }
  return match
}
