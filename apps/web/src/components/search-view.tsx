import { useMemo, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { AlertCircle, LoaderCircle, Search } from "lucide-react"
import { Button } from "./ui/button"
import type { InstalledAddon } from "../lib/api"
import type { CatalogItem } from "../lib/core"
import { posterCoverClass, posterGridClass, posterTitleClass } from "../lib/poster-layout"
import { catalogItemDetailsLabel } from "../lib/catalog-title"
import { searchAddons, searchableCatalogs, type SearchResult } from "../lib/search"
import { BrowsePosterMenu } from "./browse-poster-menu"
import { PosterWatchStatus } from "./poster-watch-status"
import { PageHeader, pageClassName } from "./ui/page"
import { EmptyState } from "./ui/empty-state"
import { mediaTypeLabel } from "../lib/catalog-title"
import { PosterArtwork } from "./poster-artwork"

export function SearchView({
  profileId,
  addons,
  query,
  onSelect,
  onManageAddons,
}: {
  profileId: string
  addons: InstalledAddon[]
  query: string
  onSelect: (item: CatalogItem) => void
  onManageAddons?: () => void
}) {
  const capableCount = searchableCatalogs(addons).length
  const search = useQuery({
    queryKey: ["search", addons.map((addon) => [addon.id, addon.enabled]), query],
    enabled: query.length > 0 && capableCount > 0,
    queryFn: () => searchAddons(addons, query),
  })
  const sections = useMemo(() => groupByPrimarySource(search.data?.results ?? []), [search.data])

  return (
    <main className={pageClassName}>
      <PageHeader
        title={query ? <>Results for “{query}”</> : "Search"}
        description={
          search.data
            ? `${search.data.results.length} ${search.data.results.length === 1 ? "title" : "titles"} from your add-ons`
            : !query
              ? "Search catalogs from your enabled add-ons."
              : capableCount === 0
                ? "Add an enabled add-on with catalog search to search titles."
                : search.isFetching
                  ? "Searching your add-ons…"
                  : "Search results will appear here."
        }
        actions={
          search.data?.failedSources && sections.length > 0 ? (
            <div className="flex w-full max-w-full flex-wrap items-center gap-2 sm:w-auto">
              <p
                role="status"
                aria-live="polite"
                className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-amber-300"
              >
                <AlertCircle className="shrink-0" size={14} />
                <span className="min-w-0 break-words">
                  {search.data.failedSources} source
                  {search.data.failedSources === 1 ? "" : "s"} unavailable; showing results from
                  reachable add-ons.
                </span>
              </p>
              <Button
                type="button"
                variant="secondary"
                aria-label={`Retry search for ${query}`}
                aria-disabled={search.isFetching}
                className={`w-full sm:w-auto ${search.isFetching ? "cursor-wait opacity-70" : ""}`}
                onClick={() => {
                  if (!search.isFetching) void search.refetch()
                }}
              >
                {search.isFetching ? "Retrying…" : "Retry search"}
              </Button>
            </div>
          ) : null
        }
      />

      <div aria-live="polite">
        {capableCount === 0 && (
          <SearchMessage
            title="No searchable add-ons"
            message="Install or enable an add-on that exposes a catalog with search support."
            actions={
              onManageAddons && (
                <Button type="button" onClick={onManageAddons}>
                  Manage add-ons
                </Button>
              )
            }
          />
        )}
        {capableCount > 0 && !query && (
          <SearchMessage
            title="Enter a title to search"
            message="Search catalogs from your enabled add-ons."
          />
        )}
        {search.isFetching && !search.data && (
          <div className="flex items-center justify-center gap-3 py-20 text-zinc-400">
            <LoaderCircle className="animate-spin text-amber-400" />
            Searching your add-ons…
          </div>
        )}
        {search.isError && (
          <SearchMessage title="Search could not start" message={search.error.message} error />
        )}
        {search.data && sections.length === 0 && (
          <SearchMessage
            title={`No results for “${query}”`}
            message={
              search.data.failedSources
                ? `${search.data.failedSources} source${search.data.failedSources === 1 ? "" : "s"} could not be reached.`
                : "Try another title or spelling."
            }
            actions={
              search.data.failedSources > 0 && (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    aria-disabled={search.isFetching}
                    className={search.isFetching ? "cursor-wait opacity-70" : undefined}
                    onClick={() => {
                      if (!search.isFetching) void search.refetch()
                    }}
                  >
                    {search.isFetching ? "Retrying…" : "Try again"}
                  </Button>
                  {onManageAddons && (
                    <Button type="button" onClick={onManageAddons}>
                      Manage add-ons
                    </Button>
                  )}
                </>
              )
            }
          />
        )}
        {sections.map((section) => (
          <section className="mb-12" key={section.key}>
            <div className="mb-4 flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <h2 className="font-display text-xl font-semibold">{section.title}</h2>
              <span className="min-w-0 break-words text-sm text-zinc-400">
                {section.addonName} · {section.catalogName}
              </span>
            </div>
            <div className={posterGridClass}>
              {section.items.map((item) => {
                const key = `${item.type}:${item.id}`
                return (
                  <div className="group relative" key={key}>
                    <button
                      className="w-full rounded-xl text-left outline-none"
                      type="button"
                      aria-label={catalogItemDetailsLabel(item.name)}
                      onClick={() => onSelect(item)}
                    >
                      <div className={posterCoverClass}>
                        <PosterArtwork src={item.poster} />
                      </div>
                    </button>
                    <div className="mt-2 flex items-start gap-1">
                      <button
                        className="min-w-0 flex-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                        type="button"
                        onClick={() => onSelect(item)}
                      >
                        <p className={posterTitleClass}>{item.name}</p>
                      </button>
                      <BrowsePosterMenu
                        profileId={profileId}
                        item={item}
                        addons={addons}
                        onSelect={() => onSelect(item)}
                      />
                    </div>
                    <div className="pointer-events-none absolute right-2 top-2">
                      <PosterWatchStatus item={item} addons={addons} />
                    </div>
                    {item.sources.length > 1 && (
                      <p className="mt-1 line-clamp-2 break-words text-xs text-zinc-500">
                        Also found in {item.sources
                          .slice(1)
                          .map((source) => `${source.addonName} · ${source.catalogName}`)
                          .join("; ")}
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </main>
  )
}

function groupByPrimarySource(results: SearchResult[]) {
  const groups = new Map<
    string,
    { key: string; title: string; addonName: string; catalogName: string; items: SearchResult[] }
  >()
  for (const result of results) {
    const source = result.sources[0]
    if (!source) continue
    const key = `${source.addonId}:${source.type}:${source.catalogId}`
    const group = groups.get(key) ?? {
      key,
      // Search catalogs are usually named after a browse list ("Popular"), which misleads here.
      title: mediaTypeLabel(source.type),
      addonName: source.addonName,
      catalogName: source.catalogName,
      items: [],
    }
    group.items.push(result)
    groups.set(key, group)
  }
  return [...groups.values()]
}

function SearchMessage({
  title,
  message,
  error = false,
  actions,
}: {
  title: string
  message: string
  error?: boolean
  actions?: ReactNode
}) {
  return (
    <EmptyState
      icon={error ? AlertCircle : Search}
      iconClassName={error ? "text-red-400" : undefined}
      title={title}
      description={message}
      actions={actions}
    />
  )
}
