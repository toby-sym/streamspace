import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot } from "react-dom/client"
import { useState } from "react"
import { Film, Search } from "lucide-react"
import type { WatchProgress } from "../../lib/api"
import { initializeCore } from "../../lib/core"
import { AppSidebar, type AppSection } from "../app-sidebar"
import { HomeHero } from "../home-hero"
import { ContinueWatching } from "../progress-view"
import { StreamspaceMark } from "../streamspace-mark"
import { Button } from "../ui/button"
import { EmptyState } from "../ui/empty-state"
import { pageClassName } from "../ui/page"
import "../../styles.css"

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const poster = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#18103d"/><stop offset=".55" stop-color="#46359b"/><stop offset="1" stop-color="#0d1324"/></linearGradient></defs><rect width="240" height="360" fill="url(#g)"/><circle cx="120" cy="132" r="48" fill="#fcd34d" opacity=".28"/><path d="M45 290 115 175l80 115" fill="none" stroke="#a5b4fc" stroke-width="4" opacity=".8"/></svg>',
)}`

const progress: WatchProgress = {
  videoId: "synthetic-episode-1",
  mediaType: "series",
  mediaId: "synthetic-quiet-orbit",
  name: "The Quiet Orbit",
  poster,
  videoTitle: "First Light",
  season: 1,
  episode: 1,
  positionMs: 8 * 60_000,
  durationMs: 10 * 60_000,
  watched: false,
  updatedAt: "2026-12-18T00:00:00.000Z",
}

function SyntheticHome() {
  const [active, setActive] = useState<AppSection>("home")
  const [empty, setEmpty] = useState(new URLSearchParams(location.search).get("state") === "empty")
  const navigate = (section: AppSection) => {
    setActive(section)
    if (section === "home") setEmpty(false)
    if (section === "library") setEmpty(true)
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <header className="app-chrome z-20 shrink-0 border-b border-white/10 bg-zinc-950/70 pl-[14px] pr-3 shadow-lg shadow-black/20 backdrop-blur-2xl sm:pl-[22px] sm:pr-6">
        <div className="flex h-16 items-center gap-3">
          <div className="flex shrink-0 items-center gap-2 font-display text-lg font-semibold">
            <StreamspaceMark className="size-8" />
            <span className="sr-only sm:not-sr-only">Streamspace</span>
          </div>
          <div className="relative mx-auto w-full max-w-xl">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" size={17} />
            <input aria-label="Search or paste a link" placeholder="Search" className="h-10 w-full rounded-xl border border-zinc-800 bg-zinc-900/80 pl-10 pr-4 text-sm text-white outline-none placeholder:text-zinc-500 focus:border-amber-400/70 focus:ring-2 focus:ring-amber-400/15" />
          </div>
          <button aria-label="Active profile: Alex" className="grid size-10 shrink-0 place-items-center rounded-full border border-cyan-300/40 bg-cyan-500/20 font-semibold text-cyan-100">A</button>
        </div>
      </header>
      <AppSidebar active={active} onNavigate={navigate} />
      <div id="app-scroll-viewport" className="mb-[calc(5.5rem+env(safe-area-inset-bottom))] min-h-0 flex-1 overflow-y-auto overscroll-contain md:mb-0 md:ml-16">
        {empty ? (
          <main className={pageClassName}>
            <EmptyState
              className="mt-8"
              icon={Film}
              title="Set up your first add-on"
              description="Add an add-on to browse catalogs and choose a source when you open a title."
              actions={<Button>Add an add-on</Button>}
            />
          </main>
        ) : (
          <main className={pageClassName}>
            <HomeHero
              profileName="Alex"
              hasProgress
              hasAddons
              addonsLoaded
              onContinueWatching={() => navigate("continue")}
              onDiscover={() => navigate("discover")}
              onManageAddons={() => navigate("addons")}
            />
            <ContinueWatching
              items={[progress]}
              addons={[]}
              profileId="synthetic-profile"
              onSelect={() => {}}
              onSeeMore={() => navigate("continue")}
            />
            <section className="border-t border-white/10 pt-5">
              <h2 className="mb-4 font-display text-xl font-semibold">Staff picks · Series</h2>
              <div className="flex gap-3 overflow-hidden">
                <article className="w-[min(44vw,180px)] shrink-0">
                  <img src={poster} alt="" className="poster-cover aspect-[2/3] w-full rounded-xl object-cover" />
                  <p className="mt-2 text-sm text-zinc-200">The Quiet Orbit</p>
                </article>
              </div>
            </section>
          </main>
        )}
      </div>
    </div>
  )
}

void initializeCore().then(() => {
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={client}>
      <SyntheticHome />
    </QueryClientProvider>,
  )
})
