import type { AddonManifest, InstalledAddon } from "./api"
import { loadCatalog, type CatalogItem } from "./core"
import { ADDON_REQUEST_TIMEOUT_MS, withTimeout } from "./async-timeout"

export interface SearchSource {
  addonId: string
  addonName: string
  catalogId: string
  catalogName: string
  type: string
}

export interface SearchResult extends CatalogItem {
  sources: SearchSource[]
}

export interface SearchResponse {
  results: SearchResult[]
  failedSources: number
  totalSources: number
}

export interface SearchCatalog {
  addon: InstalledAddon
  id: string
  type: string
}

/** True when a catalog can be queried using only the search field Streamspace supplies. */
export function catalogSupportsSearch(catalog: AddonManifest["catalogs"][number]): boolean {
  return Boolean(
    catalog.extra?.some((extra) => extra.name === "search") &&
      catalog.extra.every((extra) => !extra.isRequired || extra.name === "search"),
  )
}

export function searchableCatalogs(addons: InstalledAddon[]): SearchCatalog[] {
  return addons
    .filter((addon) => addon.enabled)
    .flatMap((addon) =>
      addon.manifest.catalogs
        .filter(catalogSupportsSearch)
        .map((catalog) => ({ addon, id: catalog.id, type: catalog.type })),
    )
}

export async function searchAddons(
  addons: InstalledAddon[],
  query: string,
  options: {
    timeoutMs?: number
    load?: typeof loadCatalog
  } = {},
): Promise<SearchResponse> {
  const catalogs = searchableCatalogs(addons)
  const timeoutMs = options.timeoutMs ?? ADDON_REQUEST_TIMEOUT_MS
  const load = options.load ?? loadCatalog
  const settled = await Promise.allSettled(
    catalogs.map(async (catalog) => {
      const items = await withTimeout(
        load(catalog.addon.manifestUrl, catalog.type, catalog.id, [
          { name: "search", value: query },
        ]),
        timeoutMs,
        "add-on search timed out",
      )
      return { catalog, items }
    }),
  )

  const merged = new Map<string, SearchResult>()
  let failedSources = 0
  for (const outcome of settled) {
    if (outcome.status === "rejected") {
      failedSources += 1
      continue
    }
    const source = {
      addonId: outcome.value.catalog.addon.id,
      addonName: outcome.value.catalog.addon.manifest.name,
      catalogId: outcome.value.catalog.id,
      catalogName:
        outcome.value.catalog.addon.manifest.catalogs.find(
          (catalog) =>
            catalog.id === outcome.value.catalog.id && catalog.type === outcome.value.catalog.type,
        )?.name ?? outcome.value.catalog.id,
      type: outcome.value.catalog.type,
    }
    for (const item of outcome.value.items) {
      const key = `${item.type}:${item.id}`
      const existing = merged.get(key)
      if (existing) {
        existing.sources.push(source)
      } else {
        merged.set(key, { ...item, sources: [source] })
      }
    }
  }

  return {
    results: [...merged.values()],
    failedSources,
    totalSources: catalogs.length,
  }
}
