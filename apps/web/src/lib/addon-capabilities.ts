import type { AddonManifest, InstalledAddon } from "./api"
import { catalogSupportsSearch } from "./search"

export interface AddonCapability {
  id: "catalogs" | "search" | "metadata" | "playback" | "subtitles" | "other"
  label: string
}

/** Capabilities this client can identify from a Stremio manifest, without probing the add-on. */
export function declaredAddonCapabilities(
  addon: Pick<InstalledAddon, "manifest">,
): AddonCapability[] {
  const manifest: AddonManifest = addon.manifest
  const capabilities: AddonCapability[] = []
  const resources = new Set(
    manifest.resources.map((resource) =>
      typeof resource === "string" ? resource : resource.name,
    ),
  )

  if (manifest.catalogs.length > 0) {
    capabilities.push({
      id: "catalogs",
      label: `${manifest.catalogs.length} ${manifest.catalogs.length === 1 ? "catalog" : "catalogs"}`,
    })
  }

  if (manifest.catalogs.some(catalogSupportsSearch)) {
    capabilities.push({ id: "search", label: "Search" })
  }

  if (resources.has("meta")) {
    capabilities.push({ id: "metadata", label: "Metadata" })
  }

  const streamResources = manifest.resources.filter(
    (resource) => (typeof resource === "string" ? resource : resource.name) === "stream",
  )
  if (streamResources.length > 0) {
    const hasUnrestrictedStream = streamResources.some(
      (resource) => typeof resource === "string" || !resource.types?.length,
    )
    const streamTypes = [
      ...new Set(
        streamResources.flatMap((resource) =>
          typeof resource === "string" ? [] : (resource.types ?? []),
        ),
      ),
    ]
    const typeLabels = streamTypes.map((type) =>
      type === "movie" ? "Movies" : type === "series" ? "Series" : "Other types",
    )
    capabilities.push({
      id: "playback",
      label:
        !hasUnrestrictedStream && typeLabels.length > 0
          ? `Playback · ${[...new Set(typeLabels)].join(", ")}`
          : "Playback sources",
    })
  }

  if (resources.has("subtitles")) {
    capabilities.push({ id: "subtitles", label: "Subtitles" })
  }

  const knownResources = new Set(["catalog", "meta", "stream", "subtitles"])
  if ([...resources].some((resource) => !knownResources.has(resource))) {
    capabilities.push({ id: "other", label: "Other resources" })
  }

  return capabilities
}
