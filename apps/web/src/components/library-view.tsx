import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertCircle, Check, Film, Info, LoaderCircle, Play, Trash2 } from "lucide-react"
import { api, type InstalledAddon, type LibraryItem, type WatchProgress } from "../lib/api"
import { addonsForResource } from "../lib/addons"
import { loadMeta, type CatalogItem, type MetaItem } from "../lib/core"
import { posterCoverClass, posterTitleSlotClass } from "../lib/poster-layout"
import { orderLibraryItems, type LibrarySort } from "../lib/library-order"
import { useLibrary, useLibraryToggle } from "../lib/library"
import { completionEpisodeIds, seriesWatchVideos } from "../lib/watch-status"
import { mediaForWatchActions, setEpisodeWatched, setVideosWatched } from "../lib/watch-actions"
import { PosterWatchStatus } from "./poster-watch-status"
import { PosterActionMenu } from "./poster-action-menu"
import { LibraryMutationFeedback } from "./library-mutation-feedback"
import { queueMenuActions } from "./queue"
import { queueItemFor } from "../lib/queue"
import { useQueueControls } from "../lib/use-queue"
import { PaginationControls } from "./pagination-controls"
import { PosterResumeButton } from "./poster-resume-button"
import { VirtualPosterGrid } from "./virtual-poster-grid"
import { Button } from "./ui/button"
import { Card } from "./ui/card"
import { PageHeader, pageClassName } from "./ui/page"
import { Select } from "./ui/select"
import { EmptyState } from "./ui/empty-state"
import { PosterArtwork } from "./poster-artwork"
import { JellyfinLibraryPreview } from "./jellyfin-library-preview"

type Filter = "all" | "movie" | "series"

interface DisplayItem {
  item: LibraryItem
  catalogItem: CatalogItem | MetaItem
  metadataAvailable: boolean
}

const PAGE_SIZE = 48

export function LibraryView({
  profileId,
  profileName,
  privateJellyfinPlayback = false,
  addons,
  onSelect,
  onMigrate,
  onBrowse,
  onManageAddons,
  privateJellyfinPlayback = false,
}: {
  profileId: string
  profileName?: string
  privateJellyfinPlayback?: boolean
  addons: InstalledAddon[]
  onSelect: (item: CatalogItem, progress?: WatchProgress) => void
  onMigrate?: () => void
  /** Offered from the empty library so there is always a next step. */
  onBrowse?: () => void
  /** Opens add-on setup directly from the empty library. */
  onManageAddons?: () => void
  /** Explicitly enabled only by a private trial app composition. */
  privateJellyfinPlayback?: boolean
}) {
  const [filter, setFilter] = useState<Filter>("all")
  const [sort, setSort] = useState<LibrarySort>("last-watched")
  const [page, setPage] = useState(0)
  const libraryControlsRef = useRef<HTMLDivElement>(null)
  const focusLibraryFilters = useCallback(() => {
    libraryControlsRef.current
      ?.querySelector<HTMLSelectElement>('select[aria-label="Media type"]')
      ?.focus()
  }, [])
  const library = useLibrary(profileId)
  const progress = useQuery({
    queryKey: ["progress", profileId, "status"],
    queryFn: () =>
      api<{ items: WatchProgress[] }>(
        `/v1/profiles/${profileId}/progress?view=status&limit=1000`,
      ).then((result) => result.items),
  })
  const latestProgress = useMemo(() => {
    const latest = new Map<string, WatchProgress>()
    for (const entry of progress.data ?? []) {
      if (entry.videoId.startsWith("conduit:completion:")) continue
      const key = `${entry.mediaType}:${entry.mediaId}`
      const current = latest.get(key)
      if (!current || Date.parse(entry.updatedAt) > Date.parse(current.updatedAt)) {
        latest.set(key, entry)
      }
    }
    return latest
  }, [progress.data])
  const resumeProgress = useMemo(() => {
    const latest = new Map<string, WatchProgress>()
    for (const entry of progress.data ?? []) {
      if (
        entry.videoId.startsWith("conduit:completion:") ||
        entry.watched ||
        entry.positionMs < 1_000
      ) continue
      const key = `${entry.mediaType}:${entry.mediaId}`
      const current = latest.get(key)
      if (!current || Date.parse(entry.updatedAt) > Date.parse(current.updatedAt)) {
        latest.set(key, entry)
      }
    }
    return latest
  }, [progress.data])
  const filteredItems = useMemo(
    () => (library.data?.items ?? []).filter(
      (item) => filter === "all" || item.type === filter,
    ),
    [filter, library.data?.items],
  )
  const statusSort = sort === "watched" || sort === "not-watched"
  const statusMetadata = useQuery({
    queryKey: [
      "library-status-metadata",
      profileId,
      filteredItems
        .filter((item) => item.type === "series")
        .map((item) => `${item.type}:${item.id}:${item.updatedAt}`),
      addons.map((addon) => [addon.id, addon.enabled]),
    ],
    enabled: statusSort && Boolean(library.data),
    queryFn: () => resolveLibraryItems(
      filteredItems.filter((item) => item.type === "series"),
      addons,
    ),
  })
  const statusMetadataByMedia = useMemo(
    () => new Map((statusMetadata.data ?? []).map((entry) => [
      `${entry.item.type}:${entry.item.id}`,
      entry,
    ])),
    [statusMetadata.data],
  )
  const episodeIdsByMedia = useMemo(
    () => new Map((statusMetadata.data ?? []).map(({ item, catalogItem }) => [
      `${item.type}:${item.id}`,
      completionEpisodeIds("videos" in catalogItem ? (catalogItem.videos ?? []) : []),
    ])),
    [statusMetadata.data],
  )
  const orderingReady = !statusSort || statusMetadata.isSuccess
  const orderedItems = useMemo(() => {
    if (!orderingReady) return []
    return orderLibraryItems(filteredItems, progress.data ?? [], sort, episodeIdsByMedia)
  }, [episodeIdsByMedia, filteredItems, orderingReady, progress.data, sort])
  const pageItems = orderedItems.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  useEffect(() => setPage(0), [filter, sort])

  const resolved = useQuery({
    queryKey: [
      "library-metadata",
      profileId,
      pageItems.map((item) => `${item.type}:${item.id}:${item.updatedAt}`),
      addons.map((addon) => [addon.id, addon.enabled]),
      statusMetadata.dataUpdatedAt,
    ],
    enabled: Boolean(library.data) && orderingReady,
    queryFn: (): Promise<DisplayItem[]> =>
      resolveLibraryItems(pageItems, addons, statusMetadataByMedia),
  })
  const items = resolved.data ?? []
  const hasError = library.isError || resolved.isError || progress.isError || statusMetadata.isError
  const retrying = library.isFetching || resolved.isFetching || progress.isFetching || statusMetadata.isFetching
  const retryFailedQueries = () => {
    if (library.isError) void library.refetch()
    if (resolved.isError) void resolved.refetch()
    if (progress.isError) void progress.refetch()
    if (statusMetadata.isError) void statusMetadata.refetch()
  }

  return (
    <main className={pageClassName}>
      <PageHeader
        title="Library"
        description={profileName ? `Saved movies and series for ${profileName}.` : "Movies and series saved to this profile."}
      />

      <JellyfinLibraryPreview
        profileId={profileId}
        privatePlaybackEnabled={privateJellyfinPlayback}
      />

      <div ref={libraryControlsRef} className="flex flex-wrap gap-3">
        <Select
          label="Media type"
          value={filter}
          options={[
            ["all", "All types"],
            ["movie", "Movies"],
            ["series", "Series"],
          ]}
          onChange={(value) => {
            setFilter(value as Filter)
            resetLibraryScroll()
          }}
        />
        <Select
          label="Sort library"
          value={sort}
          options={[
            ["last-watched", "By last watched"],
            ["name", "By name"],
            ["name-desc", "By name descending"],
            ["watched", "By watched"],
            ["not-watched", "By not watched"],
          ]}
          onChange={(value) => {
            setSort(value as LibrarySort)
            resetLibraryScroll()
          }}
        />
      </div>

      {(library.isLoading || resolved.isLoading || progress.isLoading || statusMetadata.isLoading) && (
        <div role="status" aria-live="polite" className="flex items-center justify-center gap-3 py-24 text-zinc-400">
          <LoaderCircle className="animate-spin text-amber-400" /> Loading your library…
        </div>
      )}
      {hasError && (
        <Card role="alert" className="mt-8 flex flex-wrap items-center justify-between gap-4 border-red-900/70 bg-red-950/30 p-5 text-red-200">
          <span className="flex min-w-0 items-center gap-2">
            <AlertCircle className="shrink-0" size={18} />
            Couldn&apos;t load this profile&apos;s library.
          </span>
          <Button variant="secondary" onClick={retryFailedQueries} disabled={retrying}>
            {retrying ? "Trying again…" : "Try again"}
          </Button>
        </Card>
      )}
      {!hasError && orderingReady && resolved.data && items.length === 0 && (
        <EmptyState
          className="mt-6"
          icon={Film}
          title={library.data?.items.length ? "No titles match this filter" : "Nothing saved yet"}
          description={
            library.data?.items.length ? undefined : "Titles you add to your library show up here."
          }
          actions={
            !library.data?.items.length && (
              <>
                {onBrowse && <Button onClick={onBrowse}>Browse titles</Button>}
                {onManageAddons && (
                  <Button variant="secondary" onClick={onManageAddons}>
                    Add an add-on
                  </Button>
                )}
                {onMigrate && (
                  <Button variant="secondary" onClick={onMigrate}>
                    Import from Stremio or Nuvio
                  </Button>
                )}
              </>
            )
          }
        />
      )}
      {!hasError && items.length > 0 && (
        <div className="mt-9">
          <VirtualPosterGrid
            items={items}
            itemKey={({ item }) => `${item.type}:${item.id}`}
            renderItem={({ item, catalogItem, metadataAvailable }) => {
            const latest = latestProgress.get(`${item.type}:${item.id}`)
            const resume = resumeProgress.get(`${item.type}:${item.id}`)
            const percent =
              latest && latest.durationMs > 0
                ? Math.min(100, (latest.positionMs / latest.durationMs) * 100)
                : 0
            return (
              <div>
                <div className={`relative ${posterCoverClass}`}>
                  <button
                    className="absolute inset-0 w-full text-left"
                    aria-label={`View ${catalogItem.name}`}
                    onClick={() => onSelect(catalogItem, resume)}
                  >
                    <PosterArtwork src={catalogItem.poster} />
                  </button>
                  {percent > 0 && (
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-zinc-700/90">
                      <span
                        className="block h-full bg-amber-400"
                        style={{ width: `${percent}%` }}
                      />
                    </span>
                  )}
                  <PosterResumeButton
                    title={catalogItem.name}
                    progress={latest}
                    onResume={() => onSelect(catalogItem, resume)}
                  />
                </div>
                <div className="mt-2 flex items-start gap-1">
                  <button
                    className="min-w-0 flex-1 text-left"
                    onClick={() => onSelect(catalogItem, resume)}
                  >
                    <p className={posterTitleSlotClass}>{catalogItem.name}</p>
                    {!metadataAvailable && (
                      <p className="mt-1 text-xs text-amber-400">
                        Using saved details · source unavailable
                      </p>
                    )}
                  </button>
                  <LibraryPosterMenu
                    profileId={profileId}
                    item={catalogItem}
                    progress={progress.data ?? []}
                    onSelect={() => onSelect(catalogItem, resume)}
                    onRemoveSuccess={focusLibraryFilters}
                  />
                </div>
                <div className="pointer-events-none absolute right-2 top-2">
                  <PosterWatchStatus item={catalogItem} addons={addons} />
                </div>
              </div>
            )
          }}
          />
        </div>
      )}
      <PaginationControls
        page={page}
        pageSize={PAGE_SIZE}
        total={orderedItems.length}
        onChange={setPage}
      />
    </main>
  )
}

function resetLibraryScroll() {
  const viewport = document.getElementById("app-scroll-viewport")
  if (viewport) viewport.scrollTop = 0
}

function LibraryPosterMenu({
  profileId,
  item,
  progress,
  onSelect,
  onRemoveSuccess,
}: {
  profileId: string
  item: CatalogItem | MetaItem
  progress: WatchProgress[]
  onSelect: () => void
  onRemoveSuccess: () => void
}) {
  const library = useLibraryToggle(profileId, item)
  const queue = useQueueControls(profileId)
  const queryClient = useQueryClient()
  const videos = "videos" in item ? item.videos ?? [] : []
  const seriesVideos = item.type === "series" ? seriesWatchVideos(videos) : []
  const mediaProgress = progress.filter(
    (entry) => entry.mediaType === item.type && entry.mediaId === item.id,
  )
  const complete = item.type === "series"
    ? seriesVideos.length > 0 && seriesVideos.every((video) =>
        mediaProgress.some((entry) => entry.videoId === video.id && entry.watched),
      )
    : mediaProgress.some((entry) => entry.videoId === item.id && entry.watched)
  useEffect(() => {
    if (library.succeeded) onRemoveSuccess()
  }, [library.succeeded, onRemoveSuccess])
  const watched = useMutation({
    mutationFn: () => item.type === "series"
      ? setVideosWatched(profileId, mediaForWatchActions(item), seriesVideos, mediaProgress, !complete)
      : setEpisodeWatched(
          profileId,
          mediaForWatchActions(item),
          { id: item.id, title: item.name },
          mediaProgress.find((entry) => entry.videoId === item.id),
          !complete,
        ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["progress", profileId] }),
  })
  return (
    <div className="relative inline-flex">
      <PosterActionMenu
        title={item.name}
        restoreFocusOnSelect
        actions={[
          { label: "Play", icon: <Play size={16} />, onSelect },
          { label: "Details", icon: <Info size={16} />, onSelect },
          {
            label: item.type === "series"
              ? seriesVideos.length === 0
                ? "Series episodes unavailable"
                : complete ? "Mark series unwatched" : "Mark series watched"
              : complete ? "Mark unwatched" : "Mark watched",
            icon: <Check size={16} />,
            onSelect: () => watched.mutate(),
            disabled: watched.isPending || (item.type === "series" && seriesVideos.length === 0),
          },
          ...queueMenuActions(queue, queueItemFor(item)),
          {
            label: "Remove from library",
            icon: <Trash2 size={16} />,
            onSelect: () => library.toggle(),
            destructive: true,
            disabled: library.loading,
          },
        ]}
      />
      <LibraryMutationFeedback
        pending={library.pending}
        succeeded={library.succeeded}
        action={library.action}
        error={library.error}
        onRetry={library.toggle}
      />
    </div>
  )
}


async function resolveLibraryItem(
  item: LibraryItem,
  addons: InstalledAddon[],
): Promise<DisplayItem> {
  const candidates = addonsForResource(addons, "meta", item.type, item.id)
  const attempts = await Promise.allSettled(
    candidates.map((addon) => loadMeta(addon.manifestUrl, item.type, item.id)),
  )
  const match = attempts.find(
    (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof loadMeta>>> =>
      result.status === "fulfilled",
  )
  return {
    item,
    catalogItem: match?.value ?? item,
    metadataAvailable: Boolean(match),
  }
}

async function resolveLibraryItems(
  items: LibraryItem[],
  addons: InstalledAddon[],
  cached: ReadonlyMap<string, DisplayItem> = new Map(),
): Promise<DisplayItem[]> {
  const resolved: DisplayItem[] = []
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(6, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++
      const item = items[index]!
      resolved[index] = cached.get(`${item.type}:${item.id}`) ??
        await resolveLibraryItem(item, addons)
    }
  })
  await Promise.all(workers)
  return resolved
}
