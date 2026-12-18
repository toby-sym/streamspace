import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot } from "react-dom/client"
import { Search } from "lucide-react"
import { useEffect, useState } from "react"
import type { InstalledAddon, Profile } from "../../lib/api"
import { AddonsView } from "../addons-view"
import { AppSidebar } from "../app-sidebar"
import { StreamspaceMark } from "../streamspace-mark"
import "../../styles.css"

const profile: Profile = { id: "fixture-profile", name: "Alex", isKids: false }

const manifest = {
  id: "fixture-cinema",
  version: "1",
  name: "Sample Cinema",
  description: "Synthetic catalogs and browser playback sources",
  resources: ["catalog", { name: "stream", types: ["movie", "series"] }],
  types: ["movie", "series"],
  catalogs: [
    { id: "popular", type: "movie", name: "Popular films" },
    {
      id: "search",
      type: "movie",
      name: "Search",
      extra: [{ name: "search", isRequired: true }],
    },
  ],
}

const addons: InstalledAddon[] = [
  {
    id: "fixture-cinema-install",
    manifestId: manifest.id,
    manifestUrl: "https://fixture.invalid/manifest.json",
    manifest,
    position: 0,
    enabled: true,
  },
  {
    id: "fixture-subtitles-install",
    manifestId: "fixture-subtitles",
    manifestUrl: "https://fixture.invalid/subtitles/manifest.json",
    manifest: {
      id: "fixture-subtitles",
      version: "1",
      name: "Subtitles Lab",
      description: "Synthetic subtitle-only add-on",
      resources: ["subtitles"],
      types: ["movie", "series"],
      catalogs: [],
    },
    position: 1,
    enabled: false,
  },
]

// Keep this fixture isolated: only its local manifest and profile API requests are answered.
window.fetch = async (input, init) => {
  const url = String(input)
  if (url.includes("fixture.invalid/manifest.json")) {
    return new Response(JSON.stringify(manifest), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }
  if (url.includes("/v1/profiles/fixture-profile/addons")) {
    window.dispatchEvent(
      new CustomEvent("fixture-addon-mutation", {
        detail: {
          url,
          method: (init?.method ?? "GET").toUpperCase(),
          body: typeof init?.body === "string" ? init.body : undefined,
        },
      }),
    )
    return new Response(null, { status: 204 })
  }
  throw new Error("The synthetic add-on preview blocked an unexpected network request.")
}

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

function Preview() {
  const [installedAddons, setInstalledAddons] = useState(addons)

  useEffect(() => {
    const applyMutation = (event: Event) => {
      const { url, method, body } = (event as CustomEvent<{
        url: string
        method: string
        body?: string
      }>).detail
      const addonId = url.split("/").at(-1)
      if (method === "PATCH" && addonId) {
        const values = JSON.parse(body ?? "{}") as { enabled?: boolean; position?: number }
        setInstalledAddons((current) => {
          const next = [...current]
          const index = next.findIndex((addon) => addon.id === addonId)
          if (index < 0) return current
          const addon = next[index]!
          if (values.position !== undefined) {
            const target = Math.max(0, Math.min(next.length - 1, values.position))
            next.splice(index, 1)
            next.splice(target, 0, addon)
          }
          return next.map((item) =>
            item.id === addonId && values.enabled !== undefined
              ? { ...item, enabled: values.enabled }
              : item,
          )
        })
      }
      if (method === "DELETE" && addonId) {
        setInstalledAddons((current) => current.filter((addon) => addon.id !== addonId))
      }
      if (method === "POST" && body) {
        const installed = JSON.parse(body) as {
          manifest: InstalledAddon["manifest"]
          manifestUrl: string
        }
        setInstalledAddons((current) => [
          ...current,
          {
            id: `fixture-${installed.manifest.id}-install`,
            manifestId: installed.manifest.id,
            manifestUrl: installed.manifestUrl,
            manifest: installed.manifest,
            position: current.length,
            enabled: true,
          },
        ])
      }
    }
    window.addEventListener("fixture-addon-mutation", applyMutation)
    return () => window.removeEventListener("fixture-addon-mutation", applyMutation)
  }, [])

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      <header className="app-chrome z-20 shrink-0 border-b border-white/10 bg-zinc-950/70 pl-[14px] pr-3 shadow-lg shadow-black/20 backdrop-blur-2xl sm:pl-[22px] sm:pr-6">
        <div className="flex h-16 items-center gap-3">
          <div className="flex shrink-0 items-center gap-2 font-display text-lg font-semibold">
            <StreamspaceMark className="size-8" />
            <span className="sr-only sm:not-sr-only">Streamspace</span>
          </div>
          <div className="relative mx-auto w-full max-w-xl">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" size={17} />
            <input
              aria-label="Search or paste a link"
              placeholder="Search"
              className="h-10 w-full rounded-xl border border-zinc-800 bg-zinc-900/80 pl-10 pr-4 text-sm text-white outline-none placeholder:text-zinc-500 focus:border-amber-400/70 focus:ring-2 focus:ring-amber-400/15"
            />
          </div>
          <button
            aria-label="Active profile: Alex"
            className="grid size-10 shrink-0 place-items-center rounded-full border border-cyan-300/40 bg-cyan-500/20 font-semibold text-cyan-100"
          >
            A
          </button>
        </div>
      </header>
      <AppSidebar active="addons" onNavigate={() => undefined} />
      <div className="mb-[calc(5.5rem+env(safe-area-inset-bottom))] min-h-0 flex-1 overflow-y-auto overscroll-contain md:mb-0 md:ml-16">
        <QueryClientProvider client={client}>
          <AddonsView profile={profile} addons={installedAddons} onRefresh={() => undefined} />
        </QueryClientProvider>
      </div>
    </div>
  )
}

createRoot(document.getElementById("root")!).render(<Preview />)
