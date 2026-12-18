import { useEffect, useMemo, useState } from "react"
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import {
  AlertCircle,
  Check,
  EyeOff,
  Film,
  History,
  Info,
  LoaderCircle,
  Play,
  Trash2,
} from "lucide-react"
import { api, type InstalledAddon, type WatchProgress } from "../lib/api"
import { addonsForResource } from "../lib/addons"
import {
  continueWatchingBadge,
  continueWatchingState,
  groupContinueWatching,
  type ContinueWatchingState,
} from "../lib/continue-watching"
import { loadMeta, type CatalogItem, type MetaItem } from "../lib/core"
import { useLibrary, useLibraryToggle } from "../lib/library"
import { normalizeMetaItem } from "../lib/metadata"
import { posterCoverClass, posterTitleSlotClass } from "../lib/poster-layout"
import { applyProgressOperation, progressIdentity } from "../lib/progress"
import { PaginationControls } from "./pagination-controls"
import { PosterActionMenu, type PosterAction } from "./poster-action-menu"
import { LibraryMutationFeedback } from "./library-mutation-feedback"
import { queueMenuActions } from "./queue"
import { queueItemFor } from "../lib/queue"
import { useQueueControls } from "../lib/use-queue"
import { PosterResumeButton } from "./poster-resume-button"
import { VirtualPosterGrid } from "./virtual-poster-grid"
import { Button } from "./ui/button"
import { Card } from "./ui/card"
import { PageHeader, pageClassName } from "./ui/page"
import { Select } from "./ui/select"
import { EmptyState } from "./ui/empty-state"

type Filter = "all" | "movie" | "series"
type Sort = "recent" | "title-asc" | "title-desc"
const PAGE_SIZE = 48
type ContinueWatchingOpenMode = "resume" | "details"
type ProgressListPage = { items: WatchProgress[]; nextOffset?: number | null }
const HISTORY_PAGE_SIZE = 50

export function useProgressList(
  profileId: string,
  view: "continue" | "history" | "status",
  limit = 50,
) {
  return useQuery({
    queryKey: ["progress", profileId, view],
    queryFn: async () => {
      const items: WatchProgress[] = []
      const pageSize = view === "continue" ? 1000 : limit
      let offset: number | null = 0
      do {
        const result: ProgressListPage = await api<ProgressListPage>(
          `/v1/profiles/${profileId}/progress?view=${view}&limit=${pageSize}&offset=${offset}`,
        )
        items.push(...result.items)
        offset = view === "continue" ? (result.nextOffset ?? null) : null
      } while (offset !== null)
      return items
    },
  })
}

export function ContinueWatching({
  items,
  addons,
  profileId,
  watchedProgress = [],
  onSelect,
  onSeeMore,
}: {
  items: WatchProgress[]
  addons: InstalledAddon[]
  profileId: string
  watchedProgress?: WatchProgress[]
  onSelect: (
    item: CatalogItem,
    videoId?: string,
    progress?: WatchProgress,
    mode?: ContinueWatchingOpenMode,
  ) => void
  onSeeMore: () => void
}) {
  const entries = useContinueWatchingEntries(items, addons, watchedProgress)
  if (entries.length === 0) return null
  return (
    <section className="border-t-2 border-amber-400/50 pt-4">
      <div className="mb-4 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-display text-xl font-semibold">Continue Watching</h2>
          <p className="mt-1 text-xs text-zinc-400">Pick up where you left off in this profile.</p>
        </div>
        {entries.length > 0 && (
          <button
            className="shrink-0 rounded-md px-2 py-1.5 text-xs font-semibold text-zinc-300 transition hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 motion-reduce:transition-none"
            onClick={onSeeMore}
          >
            See all
          </button>
        )}
      </div>
      <div className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {entries.map((entry) => (
          <ContinueWatchingCard
            entry={entry}
            profileId={profileId}
            onSelect={onSelect}
            key={`${entry.item.mediaType}:${entry.item.mediaId}`}
          />
        ))}
      </div>
    </section>
  )
}

// Resolve every candidate here, including hidden titles, so a metadata refresh
// can bring a newly announced episode back into the list.
export function useContinueWatchingEntries(
  items: WatchProgress[],
  addons: InstalledAddon[],
  watchedProgress: WatchProgress[],
) {
  const grouped = useMemo(() => groupContinueWatching(items), [items])
  const metadata = useQueries({
    queries: grouped.map((item) => ({
      queryKey: ["meta", item.mediaType, item.mediaId, addons.map((addon) => addon.id)],
      queryFn: () => resolveContinueMetadata(addons, toCatalogItem(item)),
      enabled: !(item.mediaType === "movie" && item.watched),
      staleTime: 5 * 60 * 1000,
      refetchInterval: 5 * 60 * 1000,
    })),
  })
  const watchedIdsByMedia = new Map<string, Set<string>>()
  for (const progress of watchedProgress) {
    if (!progress.watched) continue
    const key = `${progress.mediaType}:${progress.mediaId}`
    const ids = watchedIdsByMedia.get(key) ?? new Set<string>()
    ids.add(progress.videoId)
    watchedIdsByMedia.set(key, ids)
  }
  return grouped.flatMap((item, index) => {
    const meta = metadata[index]?.data
    const state = continueWatchingState(
      item,
      meta?.videos ?? [],
      new Date(),
      watchedIdsByMedia.get(`${item.mediaType}:${item.mediaId}`),
    )
    return state.kind === "completed" ? [] : [{ item, meta, state }]
  })
}

type ContinueWatchingEntry = ReturnType<typeof useContinueWatchingEntries>[number]

function ContinueWatchingCard({
  entry: { item, meta: metadata, state },
  profileId,
  onSelect,
}: {
  entry: ContinueWatchingEntry
  profileId: string
  onSelect: (
    item: CatalogItem,
    videoId?: string,
    progress?: WatchProgress,
    mode?: ContinueWatchingOpenMode,
  ) => void
}) {
  const meta = metadata ?? toCatalogItem(item)
  const targetVideoId =
    state.kind === "in-progress"
      ? item.videoId
      : state.kind === "new-episode" || state.kind === "next-up"
        ? state.video.id
        : undefined
  // Next-up entries do not have a row for the target episode yet. Keep the
  // completed anchor row so playback can carry its saved source forward.
  const selectedProgress =
    state.kind === "in-progress" || state.kind === "new-episode" || state.kind === "next-up"
      ? item
      : undefined
  const catalogItem: CatalogItem = {
    id: item.mediaId,
    type: item.mediaType,
    name: item.name,
    poster: meta.poster ?? item.poster,
    background: meta.background,
  }
  const open = (mode: ContinueWatchingOpenMode = "resume") =>
    onSelect(catalogItem, targetVideoId, selectedProgress, mode)
  const badge = continueWatchingBadge(item, state, !!metadata)
  const season = state.video?.season ?? item.season
  const episode = state.video?.episode ?? item.episode
  const episodeTitle =
    state.video?.title ?? item.videoTitle ?? (item.mediaType === "series" ? undefined : "Movie")
  const percent =
    state.kind === "in-progress" && item.durationMs > 0
      ? Math.min(100, (item.positionMs / item.durationMs) * 100)
      : 0

  return (
    <article className="group relative w-[min(88vw,24rem)] shrink-0 snap-start sm:w-[340px] lg:w-[360px]">
      <button
        type="button"
        className="relative block aspect-video w-full overflow-hidden rounded-2xl border border-white/10 bg-zinc-900 text-left shadow-lg shadow-black/20 outline-none transition duration-200 hover:border-white/25 focus-visible:ring-2 focus-visible:ring-amber-300"
        aria-label={continueWatchingAriaLabel(item, state)}
        onClick={() => open("resume")}
      >
        <PreviewImage
          sources={[
            { src: state.video?.thumbnail, fit: "cover" },
            { src: catalogItem.background, fit: "cover" },
            { src: catalogItem.poster, fit: "contain" },
          ]}
          alt=""
        />
        <span className="absolute inset-0 bg-gradient-to-t from-black via-black/15 to-transparent" />
        {targetVideoId && (
          <span
            aria-hidden="true"
            data-resume-indicator
            className="pointer-events-none absolute inset-0 grid place-items-center"
          >
            <span className="grid size-11 place-items-center rounded-full border border-white/20 bg-black/45 text-white shadow-lg backdrop-blur-sm">
              <Play className="ml-0.5 fill-current" size={18} />
            </span>
          </span>
        )}
        {badge && (
          <span
            className={`absolute right-2.5 top-2.5 rounded-md px-2.5 py-1.5 text-[11px] font-bold tracking-wide text-white shadow-lg backdrop-blur-md ${
              state.kind === "new-episode" ? "bg-blue-600" : "bg-zinc-950/80"
            }`}
          >
            {badge}
          </span>
        )}
        <span className="absolute bottom-3 left-3 right-11">
          {item.mediaType === "series" && season != null && episode != null && (
            <span className="mb-0.5 block text-[11px] font-bold uppercase tracking-[0.08em] text-zinc-100">
              S{season} E{episode}
            </span>
          )}
          <span className="block truncate font-display text-base font-semibold text-white">
            {item.name}
          </span>
          {episodeTitle && (
            <span className="mt-0.5 block truncate text-xs font-medium text-zinc-300">
              {episodeTitle}
            </span>
          )}
        </span>
        {percent > 0 && (
          <span className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
            <span className="block h-full bg-amber-400" style={{ width: `${percent}%` }} />
          </span>
        )}
      </button>
      <div className="absolute bottom-2 right-2 z-10 rounded-lg bg-black/55 opacity-70 backdrop-blur-sm transition group-hover:opacity-100 group-focus-within:opacity-100">
        <ProgressMenu
          item={item}
          profileId={profileId}
          onOpen={() => open("resume")}
          onDetails={() => open("details")}
          history={false}
          playable={
            state.kind === "in-progress" || state.kind === "new-episode" || state.kind === "next-up"
          }
          showWatchAction={
            state.kind !== "new-episode" && state.kind !== "next-up" && state.kind !== "scheduled"
          }
        />
      </div>
    </article>
  )
}

export function ContinueWatchingView({
  profileId,
  profileName,
  addons,
  onBrowse,
  onSelect,
}: {
  profileId: string
  profileName?: string
  addons: InstalledAddon[]
  onBrowse?: () => void
  onSelect: (
    item: CatalogItem,
    videoId?: string,
    progress?: WatchProgress,
    mode?: ContinueWatchingOpenMode,
  ) => void
}) {
  const progress = useProgressList(profileId, "continue", 50)
  const watchedProgress = useProgressList(profileId, "status", 1000)
  const entries = useContinueWatchingEntries(
    progress.data ?? [],
    addons,
    watchedProgress.data ?? [],
  )
  const [filter, setFilter] = useState<Filter>("all")
  const [sort, setSort] = useState<Sort>("recent")
  const [page, setPage] = useState(0)
  const grouped = useMemo(() => {
    return entries
      .filter(({ item }) => filter === "all" || item.mediaType === filter)
      .sort(({ item: a }, { item: b }) => {
        if (sort === "title-asc") return a.name.localeCompare(b.name)
        if (sort === "title-desc") return b.name.localeCompare(a.name)
        const delta = Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
        return delta
      })
  }, [filter, entries, sort])
  const visiblePage = Math.min(page, Math.max(0, Math.ceil(grouped.length / PAGE_SIZE) - 1))
  const pageItems = grouped.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE)
  useEffect(() => setPage(0), [filter, sort])
  const loading = progress.isLoading || watchedProgress.isLoading
  const failed = progress.isError || watchedProgress.isError
  const retry = () => {
    if (progress.isError) void progress.refetch()
    if (watchedProgress.isError) void watchedProgress.refetch()
  }

  return (
    <main className={pageClassName}>
      <PageHeader
        title="Continue Watching"
        description={
          profileName
            ? `Movies and series currently in progress for ${profileName}.`
            : "Movies and series currently in progress in this profile."
        }
      />
      <div className="flex flex-wrap gap-3">
        <Select
          label="Media type"
          value={filter}
          options={[
            ["all", "All types"],
            ["movie", "Movies"],
            ["series", "Series"],
          ]}
          onChange={(value) => setFilter(value as Filter)}
        />
        <Select
          label="Sort titles"
          value={sort}
          options={[
            ["recent", "By last watched"],
            ["title-asc", "By name"],
            ["title-desc", "By name descending"],
          ]}
          onChange={(value) => setSort(value as Sort)}
        />
      </div>
      {loading && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-center gap-3 py-24 text-zinc-400"
        >
          <LoaderCircle className="animate-spin text-amber-400" /> Loading Continue Watching…
        </div>
      )}
      {failed && (
        <Card
          role="alert"
          className="mt-8 flex flex-wrap items-center justify-between gap-4 border-red-900/70 bg-red-950/30 p-5 text-red-200"
        >
          <span className="flex min-w-0 items-center gap-2">
            <AlertCircle className="shrink-0" size={18} />
            Couldn&apos;t load this profile&apos;s Continue Watching list.
          </span>
          <Button
            variant="secondary"
            onClick={retry}
            disabled={progress.isFetching || watchedProgress.isFetching}
          >
            {progress.isFetching || watchedProgress.isFetching ? "Trying again…" : "Try again"}
          </Button>
        </Card>
      )}
      {!loading && !failed && pageItems.length === 0 && (
        <EmptyState
          className="mt-6"
          icon={History}
          title="Nothing to continue watching yet"
          description="Titles you start watching in this profile show up here."
          actions={onBrowse && <Button onClick={onBrowse}>Browse titles</Button>}
        />
      )}
      {!failed && pageItems.length > 0 && (
        <div className="mt-9">
          <VirtualPosterGrid
            items={pageItems}
            itemKey={({ item }) => `${item.mediaType}:${item.mediaId}`}
            renderItem={({ item, meta, state }) => (
              <ProgressCard
                item={item}
                state={state}
                profileId={profileId}
                onSelect={(_item, _videoId, _progress, mode) =>
                  onSelect(
                    meta ?? toCatalogItem(item),
                    state.kind === "in-progress"
                      ? item.videoId
                      : state.kind === "next-up" || state.kind === "new-episode"
                        ? state.video.id
                        : undefined,
                    state.kind === "in-progress" ||
                      state.kind === "next-up" ||
                      state.kind === "new-episode"
                      ? item
                      : undefined,
                    mode,
                  )
                }
              />
            )}
          />
        </div>
      )}
      <PaginationControls
        page={visiblePage}
        pageSize={PAGE_SIZE}
        total={grouped.length}
        onChange={setPage}
      />
    </main>
  )
}

export function ViewingHistoryView({
  profileId,
  profileName,
  onSelect,
  onBrowse,
}: {
  profileId: string
  profileName?: string
  onSelect: (
    item: CatalogItem,
    videoId?: string,
    progress?: WatchProgress,
    mode?: ContinueWatchingOpenMode,
  ) => void
  onBrowse?: () => void
}) {
  const [filter, setFilter] = useState<Filter>("all")
  const history = useInfiniteQuery({
    queryKey: ["progress", profileId, "history"],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api<ProgressListPage>(
        `/v1/profiles/${profileId}/progress?view=history&limit=${HISTORY_PAGE_SIZE}&offset=${pageParam}`,
      ),
    getNextPageParam: (lastPage, pages) =>
      lastPage.items.length === HISTORY_PAGE_SIZE ? pages.length * HISTORY_PAGE_SIZE : undefined,
  })
  const items = history.data?.pages.flatMap((page) => page.items) ?? []
  const filteredItems = items.filter((item) => filter === "all" || item.mediaType === filter)
  const olderMatchesMayExist = filteredItems.length === 0 && history.hasNextPage

  return (
    <main className={pageClassName}>
      <PageHeader
        title="Viewing history"
        description={
          profileName
            ? `Recent movies and episodes watched in ${profileName}'s profile.`
            : "Recent movies and episodes watched in this profile."
        }
      />
      <div className="flex flex-wrap gap-3">
        <Select
          label="Media type"
          value={filter}
          options={[
            ["all", "All types"],
            ["movie", "Movies"],
            ["series", "Series"],
          ]}
          onChange={(value) => setFilter(value as Filter)}
        />
      </div>
      {history.isLoading && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-center gap-3 py-24 text-zinc-400"
        >
          <LoaderCircle className="animate-spin text-amber-400" /> Loading viewing history…
        </div>
      )}
      {history.isError && (
        <Card
          role="alert"
          className="mt-8 flex flex-wrap items-center justify-between gap-4 border-red-900/70 bg-red-950/30 p-5 text-red-200"
        >
          <span className="flex min-w-0 items-center gap-2">
            <AlertCircle className="shrink-0" size={18} />
            Couldn&apos;t load viewing history for this profile.
          </span>
          <Button
            variant="secondary"
            onClick={() => void history.refetch()}
            disabled={history.isFetching}
          >
            {history.isFetching ? "Trying again…" : "Try again"}
          </Button>
        </Card>
      )}
      {history.isSuccess && filteredItems.length === 0 && (
        <EmptyState
          className="mt-6"
          icon={History}
          title={
            items.length
              ? olderMatchesMayExist
                ? "No matches in recent history"
                : "No history matches this filter"
              : "No viewing history yet"
          }
          description={
            olderMatchesMayExist
              ? `Load older history to check for ${filter === "movie" ? "movies" : "series"}.`
              : items.length
                ? undefined
                : "Movies and episodes watched in this profile will appear here."
          }
          actions={
            items.length ? (
              olderMatchesMayExist ? (
                <Button
                  variant="secondary"
                  onClick={() => void history.fetchNextPage()}
                  disabled={history.isFetchingNextPage}
                >
                  {history.isFetchingNextPage ? "Searching older history…" : "Search older history"}
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => setFilter("all")}>
                  Show all types
                </Button>
              )
            ) : (
              onBrowse && <Button onClick={onBrowse}>Browse titles</Button>
            )
          }
        />
      )}
      {filteredItems.length > 0 && (
        <div className="mt-9">
          <VirtualPosterGrid
            items={filteredItems}
            itemKey={(item) => `${item.mediaType}:${item.mediaId}:${item.videoId}`}
            renderItem={(item) => (
              <ProgressCard item={item} profileId={profileId} history onSelect={onSelect} />
            )}
          />
        </div>
      )}
      {history.hasNextPage && filteredItems.length > 0 && (
        <div className="mt-8 flex justify-center">
          <Button
            variant="secondary"
            onClick={() => void history.fetchNextPage()}
            disabled={history.isFetchingNextPage}
          >
            {history.isFetchingNextPage ? "Loading older history…" : "Load older history"}
          </Button>
        </div>
      )}
    </main>
  )
}

function ProgressCard({
  item,
  profileId,
  onSelect,
  history = false,
  state,
}: {
  item: WatchProgress
  profileId: string
  onSelect: (
    item: CatalogItem,
    videoId: string,
    progress: WatchProgress,
    mode?: ContinueWatchingOpenMode,
  ) => void
  history?: boolean
  state?: ContinueWatchingState
}) {
  const catalogItem = toCatalogItem(item)
  const playable =
    !state ||
    state.kind === "in-progress" ||
    state.kind === "next-up" ||
    state.kind === "new-episode"
  const percent =
    (!state || state.kind === "in-progress") && item.durationMs
      ? Math.min(100, (item.positionMs / item.durationMs) * 100)
      : 0
  const open = (mode: ContinueWatchingOpenMode = "resume") =>
    onSelect(catalogItem, item.videoId, item, mode)
  return (
    <div>
      <div className={`relative ${posterCoverClass}`}>
        <button
          className="absolute inset-0 w-full text-left"
          aria-label={`View ${item.name}`}
          onClick={() => open(playable ? "resume" : "details")}
        >
          {item.poster ? (
            <img className="h-full w-full object-cover" src={item.poster} alt="" loading="lazy" />
          ) : (
            <div className="grid h-full place-items-center text-zinc-600">
              <Film />
            </div>
          )}
        </button>
        {percent > 0 && (
          <span className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-zinc-700">
            <span className="block h-full bg-amber-400" style={{ width: `${percent}%` }} />
          </span>
        )}
        <PosterResumeButton title={item.name} progress={item} onResume={() => open("resume")} />
      </div>
      <div className="mt-2 flex items-start gap-1">
        <button
          className="min-w-0 flex-1 text-left"
          onClick={() => open(playable ? "resume" : "details")}
        >
          <p className={posterTitleSlotClass}>{item.name}</p>
          <p className="line-clamp-1 text-xs text-zinc-400">
            {state ? continueWatchingBadge(item, state) : episodeLabel(item)}
          </p>
        </button>
        <ProgressMenu
          item={item}
          profileId={profileId}
          onOpen={() => open("resume")}
          onDetails={() => open("details")}
          history={history}
          playable={playable}
          showWatchAction={!state || state.kind === "in-progress" || state.kind === "caught-up"}
        />
      </div>
    </div>
  )
}

function ProgressMenu({
  item,
  profileId,
  onOpen,
  onDetails,
  history,
  playable = true,
  showWatchAction = true,
}: {
  item: WatchProgress
  profileId: string
  onOpen: () => void
  onDetails?: () => void
  history: boolean
  playable?: boolean
  showWatchAction?: boolean
}) {
  const queryClient = useQueryClient()
  const library = useLibrary(profileId)
  const libraryToggle = useLibraryToggle(profileId, toCatalogItem(item))
  const queue = useQueueControls(profileId)
  const queueItem = queueItemFor(
    { id: item.mediaId, type: item.mediaType, name: item.name, poster: item.poster },
    item.mediaType === "series"
      ? { id: item.videoId, title: item.videoTitle, season: item.season, episode: item.episode }
      : undefined,
  )
  const saved = library.data?.items.some(
    (entry) => entry.type === item.mediaType && entry.id === item.mediaId,
  )
  const setWatched = useMutation({
    mutationFn: (watched: boolean) =>
      applyProgressOperation(profileId, {
        type: "upsert",
        identity: { ...progressIdentity(item), videoId: item.videoId },
        name: item.name,
        ...(item.poster ? { poster: item.poster } : {}),
        ...(item.videoTitle ? { videoTitle: item.videoTitle } : {}),
        positionMs: watched ? item.durationMs || item.positionMs : item.positionMs,
        durationMs: item.durationMs,
        watched,
        ...(item.playbackSource ? { playbackSource: item.playbackSource } : {}),
        checkpointSessionId: crypto.randomUUID(),
        checkpointSequence: 1,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["progress", profileId] }),
  })
  const dismiss = useMutation({
    mutationFn: () =>
      applyProgressOperation(profileId, {
        type: "dismissTitle",
        identity: progressIdentity(item),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["progress", profileId] }),
  })
  const remove = useMutation({
    mutationFn: () =>
      applyProgressOperation(profileId, {
        type: "deleteEpisode",
        identity: progressIdentity(item),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["progress", profileId] }),
  })
  const actions: PosterAction[] = [
    ...(playable
      ? [
          {
            label: item.positionMs > 0 && !item.watched ? "Resume" : "Play",
            icon: <Play size={16} />,
            onSelect: onOpen,
          },
        ]
      : []),
    { label: "Details", icon: <Info size={16} />, onSelect: onDetails ?? onOpen },
    ...(showWatchAction
      ? [
          {
            label: item.watched
              ? "Mark unwatched"
              : item.mediaType === "series"
                ? "Mark episode watched"
                : "Mark watched",
            icon: <Check size={16} />,
            onSelect: () => setWatched.mutate(!item.watched),
            disabled: setWatched.isPending,
          },
        ]
      : []),
    ...queueMenuActions(queue, queueItem),
  ]
  if (history) {
    if (saved) {
      actions.push({
        label: "Remove from library",
        icon: <Trash2 size={16} />,
        onSelect: () => libraryToggle.toggle(),
        destructive: true,
        disabled: libraryToggle.loading,
      })
    }
    actions.push({
      label: "Remove from history",
      icon: <Trash2 size={16} />,
      onSelect: () => remove.mutate(),
      destructive: true,
      disabled: remove.isPending,
    })
  } else {
    actions.push({
      label: "Remove from Continue Watching",
      icon: <EyeOff size={16} />,
      onSelect: () => dismiss.mutate(),
      disabled: dismiss.isPending,
    })
  }
  return (
    <div className="relative inline-flex">
      <PosterActionMenu title={item.name} actions={actions} />
      <LibraryMutationFeedback
        pending={libraryToggle.pending}
        succeeded={libraryToggle.succeeded}
        action={libraryToggle.action}
        error={libraryToggle.error}
        onRetry={libraryToggle.toggle}
      />
    </div>
  )
}

function toCatalogItem(item: WatchProgress): CatalogItem {
  return { id: item.mediaId, type: item.mediaType, name: item.name, poster: item.poster }
}

function continueWatchingAriaLabel(item: WatchProgress, state: ContinueWatchingState): string {
  if (state.kind === "new-episode") return `Play the new episode of ${item.name}`
  if (state.kind === "next-up") return `Play the next episode of ${item.name}`
  if (state.kind === "scheduled") return `View ${item.name}, next episode ${state.label}`
  if (state.kind === "caught-up") return `View ${item.name}, caught up`
  return `Resume ${item.name}`
}

function PreviewImage({
  sources,
  alt,
}: {
  sources: Array<{ src?: string; fit: "cover" | "contain" }>
  alt: string
}) {
  const [failed, setFailed] = useState<string[]>([])
  const source = sources.find((candidate): candidate is { src: string; fit: "cover" | "contain" } =>
    Boolean(candidate.src && !failed.includes(candidate.src)),
  )
  if (!source)
    return (
      <span className="grid h-full place-items-center text-zinc-600">
        <Film />
      </span>
    )
  if (source.fit === "contain") {
    return (
      <span className="relative block h-full w-full overflow-hidden bg-black">
        <img
          className="absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-xl"
          src={source.src}
          alt=""
          aria-hidden="true"
        />
        <img
          className="relative h-full w-full object-contain"
          src={source.src}
          alt={alt}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed((current) => [...current, source.src])}
        />
      </span>
    )
  }
  return (
    <img
      className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]"
      src={source.src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed((current) => [...current, source.src])}
    />
  )
}

const metadataWaiters: Array<() => void> = []
let activeMetadataRequests = 0

async function resolveContinueMetadata(
  addons: InstalledAddon[],
  item: CatalogItem,
): Promise<MetaItem> {
  if (activeMetadataRequests >= 4) {
    await new Promise<void>((resolve) => metadataWaiters.push(resolve))
  } else {
    activeMetadataRequests++
  }
  try {
    const candidates = addonsForResource(addons, "meta", item.type, item.id)
    const results = await Promise.allSettled(
      candidates.map((addon) => loadMeta(addon.manifestUrl, item.type, item.id)),
    )
    const matches = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    )
    const match = matches.find((meta) => meta.videos?.length) ?? matches[0]
    if (!match) throw new Error("Continue Watching metadata is unavailable")
    return normalizeMetaItem(match, item)
  } finally {
    const next = metadataWaiters.shift()
    if (next) next()
    else activeMetadataRequests--
  }
}

function episodeLabel(item: WatchProgress) {
  if (item.season != null && item.episode != null)
    return `S${item.season} E${item.episode}${item.videoTitle ? ` · ${item.videoTitle}` : ""}`
  return item.videoTitle ?? (item.watched ? "Watched" : "Resume")
}
