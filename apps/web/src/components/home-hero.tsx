import { Compass, Play, Puzzle, Settings2 } from "lucide-react"
import { Button } from "./ui/button"

export function HomeHero({
  profileName,
  hasProgress,
  hasAddons,
  addonsLoaded,
  onContinueWatching,
  onDiscover,
  onManageAddons,
}: {
  profileName: string
  hasProgress: boolean
  hasAddons: boolean
  addonsLoaded: boolean
  onContinueWatching: () => void
  onDiscover: () => void
  onManageAddons: () => void
}) {
  const primaryAction = hasProgress
    ? { label: "Continue Watching", icon: Play, onClick: onContinueWatching }
    : hasAddons
      ? { label: "Explore catalogs", icon: Compass, onClick: onDiscover }
      : addonsLoaded
        ? { label: "Add your first add-on", icon: Puzzle, onClick: onManageAddons }
        : { label: "Explore catalogs", icon: Compass, onClick: onDiscover }
  const PrimaryIcon = primaryAction.icon

  return (
    <section
      aria-labelledby="home-hero-title"
      className="relative isolate mb-8 overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-zinc-900 via-zinc-950 to-indigo-950/80 p-5 shadow-xl shadow-black/20 sm:mb-10 sm:p-8"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-16 -top-24 z-0 size-64 rounded-full bg-amber-300/10 blur-3xl"
      />
      <div className="relative z-10 max-w-3xl">
        <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-300">
          Your Home
        </p>
        <h1
          id="home-hero-title"
          className="break-words font-display text-2xl font-semibold leading-tight tracking-tight text-white sm:text-3xl"
        >
          Welcome back, {profileName}
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-300 sm:text-base">
          {hasProgress
            ? "Pick up where you left off, or explore the catalogs from your add-ons."
            : hasAddons || !addonsLoaded
              ? "Explore movies and series from the catalogs your add-ons provide."
              : "Add an add-on to browse catalogs and choose a source when you open a title."}
        </p>
        <div className="mt-5 flex flex-wrap gap-2.5">
          <Button
            onClick={primaryAction.onClick}
            className="w-full focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 motion-reduce:transition-none sm:w-auto"
          >
            <PrimaryIcon aria-hidden="true" size={16} />
            {primaryAction.label}
          </Button>
          {hasProgress && (
            <Button
              size="sm"
              variant="secondary"
              onClick={onDiscover}
              className="w-auto motion-reduce:transition-none"
            >
              <Compass aria-hidden="true" size={16} />
              Streaming
            </Button>
          )}
          {!hasProgress && hasAddons && (
            <Button
              size="sm"
              variant="secondary"
              onClick={onManageAddons}
              className="w-auto motion-reduce:transition-none"
            >
              <Settings2 aria-hidden="true" size={16} />
              Manage add-ons
            </Button>
          )}
        </div>
      </div>
    </section>
  )
}
