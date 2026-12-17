import type { CatalogItem } from "./core"

const STREAMSPACE_HISTORY_KEY = "__streamspaceNavigation"

export interface StreamspaceViewSnapshot {
  section: string
  searchInput: string
}

export interface StreamspaceTitleSnapshot {
  item: CatalogItem
  videoId?: string
}

export interface StreamspaceNavigationSnapshot {
  view?: StreamspaceViewSnapshot
  title?: StreamspaceTitleSnapshot
}

type HistoryState = Record<string, unknown> & {
  [STREAMSPACE_HISTORY_KEY]?: StreamspaceNavigationSnapshot
}

export function readStreamspaceNavigation(state: unknown = window.history.state) {
  if (!state || typeof state !== "object") return {}
  const navigation = (state as HistoryState)[STREAMSPACE_HISTORY_KEY]
  return navigation && typeof navigation === "object" ? navigation : {}
}

export function writeStreamspaceNavigation(
  update: Partial<StreamspaceNavigationSnapshot>,
  mode: "push" | "replace" = "replace",
) {
  const current = window.history.state
  const historyState: HistoryState =
    current && typeof current === "object" ? current : {}
  const navigation = readStreamspaceNavigation(historyState)
  const nextState: HistoryState = {
    ...historyState,
    [STREAMSPACE_HISTORY_KEY]: { ...navigation, ...update },
  }

  if (mode === "push") {
    window.history.pushState(nextState, "", window.location.href)
  } else {
    window.history.replaceState(nextState, "", window.location.href)
  }
}
