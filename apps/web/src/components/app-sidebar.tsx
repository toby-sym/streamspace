import {
  CalendarDays,
  Download,
  CirclePlus,
  Compass,
  CirclePlay,
  Home,
  History,
  Library,
  Puzzle,
  Settings,
  type LucideIcon,
} from "lucide-react"

export type AppSection = "home" | "discover" | "library" | "continue" | "history" | "calendar" | "requests" | "addons" | "settings" | "updates"

const items: Array<{ id: AppSection; label: string; icon: LucideIcon; primary?: boolean }> = [
  { id: "discover", label: "Streaming", icon: Compass, primary: true },
  { id: "library", label: "Library", icon: Library, primary: true },
  { id: "requests", label: "Add to Library", icon: CirclePlus, primary: true },
  { id: "home", label: "Home", icon: Home, primary: true },
  { id: "continue", label: "Continue", icon: CirclePlay, primary: true },
  { id: "history", label: "History", icon: History, primary: true },
  { id: "calendar", label: "Calendar", icon: CalendarDays },
  { id: "addons", label: "Add-ons", icon: Puzzle },
  { id: "updates", label: "Updates", icon: Download },
  { id: "settings", label: "Settings", icon: Settings, primary: true },
]

export function AppSidebar({
  active,
  onNavigate,
  updateCount = 0,
}: {
  updateCount?: number
  /** Undefined while search results replace the section, so no item looks current. */
  active?: AppSection
  onNavigate: (section: AppSection) => void
}) {
  return (
    <aside className="app-sidebar app-chrome fixed bottom-3 left-3 right-3 z-30 rounded-3xl border border-white/15 bg-zinc-900/65 shadow-2xl shadow-black/60 backdrop-blur-2xl md:bottom-auto md:left-0 md:right-auto md:top-16 md:h-[calc(100vh-4rem)] md:w-16 md:rounded-none md:border-b-0 md:border-l-0 md:border-t-0 md:border-r md:border-zinc-800 md:bg-zinc-950/85">
      <nav
        className="mx-auto flex h-16 max-w-lg touch-pan-x items-center justify-start gap-1 overflow-x-auto px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:h-full md:touch-auto md:flex-col md:justify-start md:gap-2 md:overflow-visible md:py-4"
        aria-label="Main navigation"
      >
        {items.map((item) => {
          const Icon = item.icon
          const selected = active === item.id
          return (
            <button
              key={item.id}
              data-section={item.id}
              className={`group relative grid h-11 shrink-0 place-items-center gap-0.5 rounded-xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 ${item.id === "requests" ? "w-[4.75rem] md:w-11" : "w-11"} ${item.primary ? "" : "hidden md:grid"} ${
                selected
                  ? "bg-amber-400/15 text-amber-300"
                  : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              }`}
              aria-label={item.id === "updates" && updateCount ? `Updates, ${updateCount} available` : item.id === "continue" ? "Continue Watching" : item.label}
              aria-current={selected ? "page" : undefined}
              onClick={() => onNavigate(item.id)}
            >
              {item.id === "updates" && updateCount > 0 && <span className="absolute right-0 top-0 text-[10px] text-white">{updateCount}</span>}
              <Icon size={20} strokeWidth={selected ? 2.4 : 2} />
              {item.primary && (
                <span className="max-w-full truncate text-[10px] font-medium leading-3 md:hidden">
                  {item.label}
                </span>
              )}
              <span className="pointer-events-none absolute bottom-[calc(100%+0.4rem)] left-1/2 z-50 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-100 opacity-0 shadow-xl transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 md:bottom-auto md:left-[calc(100%+0.6rem)] md:block md:translate-x-0">
                {item.label}
              </span>
            </button>
          )
        })}
      </nav>
    </aside>
  )
}
