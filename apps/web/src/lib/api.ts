import { API_URL, DESKTOP_SESSION_TOKEN } from "./auth"
import type { PlaybackSource } from "./stream-selection"

export type { PlaybackSource } from "./stream-selection"

export interface Profile {
  id: string
  name: string
  isKids: boolean
  usesPrimaryAddons?: boolean
  avatarColor?: string | null
  avatarUrl?: string | null
  homeRows?: HomeRowSetting[]
}

/** A profile's saved choice for one home catalog row. Array order is display order. */
export interface HomeRowSetting {
  key: string
  enabled: boolean
  title?: string
}

export interface Household {
  id: string
  name: string
  role: string
  profiles: Profile[]
}

export interface Bootstrap {
  households: Household[]
}

export interface AddonManifest {
  id: string
  version: string
  name: string
  description?: string
  logo?: string
  resources: Array<
    | string
    | {
        name: string
        types?: string[]
        idPrefixes?: string[]
      }
  >
  types: string[]
  catalogs: Array<{
    id: string
    type: string
    name?: string
    extra?: Array<{
      name: string
      isRequired?: boolean
      options?: string[]
      optionsLimit?: number
    }>
  }>
}

export interface InstalledAddon {
  id: string
  manifestId: string
  manifestUrl: string
  manifest: AddonManifest
  position: number
  enabled: boolean
}

export interface LibraryItem {
  id: string
  type: "movie" | "series"
  name: string
  poster?: string
  background?: string
  description?: string
  releaseInfo?: string
  runtime?: string
  createdAt: string
  updatedAt: string
}

/** Metadata returned by the experimental server-side Jellyfin library adapter. */
export interface JellyfinLibraryItem {
  id: string
  type: "movie" | "series"
  name: string
  description?: string
  releaseInfo?: string
  runtime?: string
}

/** One entry of a profile's playback queue. Movies use their media id as the video id. */
/** Metadata returned by the optional server-side Jellyfin browse adapter. */
export interface JellyfinLibraryItem {
  id: string
  type: "movie" | "series"
  name: string
  description?: string
  releaseInfo?: string
  runtime?: string
}

export interface QueueItem {
  mediaType: "movie" | "series"
  mediaId: string
  videoId: string
  name: string
  poster?: string
  artwork?: string
  videoTitle?: string
  season?: number
  episode?: number
}

export interface WatchProgress {
  canonicalTitleId?: string
  canonicalEpisodeKey?: string
  revision?: number
  videoId: string
  mediaType: string
  mediaId: string
  name: string
  poster?: string
  videoTitle?: string
  season?: number
  episode?: number
  positionMs: number
  durationMs: number
  watched: boolean
  dismissed?: boolean
  continueWatching?: boolean
  playbackSource?: PlaybackSource
  updatedAt: string
}

export interface ProgressMetadata {
  mediaType: string
  mediaId: string
  name: string
  poster?: string
  videoTitle?: string
  season?: number
  episode?: number
}

export interface PlayerArtwork {
  background?: string
  logo?: string
  poster?: string
}

export type SeerrRequestPreview =
  | { state: "profile-unlinked" | "session-expired" | "session-unavailable" | "no-request-permission" }
  | {
      state: "ready"
      items: Array<{
        id: number
        type: "movie" | "series"
        title: string
        overview?: string
        /** Present only in local browser fixtures; never returned by the production adapter. */
        seasons?: number[]
        availability: "unknown" | "pending" | "processing" | "partially-available" | "available" | "deleted"
        requestStatus: "not-requested" | "pending-approval" | "approved" | "declined" | "unknown"
      }>
      hasMore: boolean
      /** Test-only opt-in; the normal server adapter does not advertise write mode. */
      submissionMode?: "mock" | "live"
    }

export type SeerrOwnRequestList =
  | { state: "ready-for-read"; requests: Array<{ type: "movie" | "series" | "unknown"; title?: string; availability: "unknown" | "pending" | "processing" | "partially-available" | "available" | "deleted"; requestStatus: "not-requested" | "pending-approval" | "approved" | "declined" | "unknown" }>; hasMore: boolean; syntheticFixture?: true }
  | { state: "profile-unlinked" | "session-expired" | "session-unavailable" | "no-request-permission"; requests: [] }

export interface SeerrConnectionReadiness {
  state:
    | "profile-unlinked"
    | "session-expired"
    | "session-unavailable"
    | "no-request-permission"
    | "ready-for-read"
  canUnlink: boolean
  canLink?: boolean
}

export type SeerrSessionLinkResult =
  | { state: "linked" }
  | { state: "invalid-credentials" }
  | { state: "not-authorized" }
  | { state: "session-unavailable" }

export type SeerrRequestSubmissionResult =
  | { state: "submitted" }
  | { state: "duplicate" }
  | { state: "provider-rejected" }
  | { state: "outcome-unknown" }
  | { state: "disabled" | "profile-unlinked" | "session-unavailable" | "profile-session-mismatch" | "not-authorized" }

export interface SeerrMockRequestResult {
  state: "queued"
  mediaId: number
  mediaType: "movie" | "tv"
  seasons?: number[]
  availability: "pending"
  requestStatus: "pending-approval"
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = requestHeaders(init)
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: "include",
    headers,
  })
  if (!response.ok) {
    const message = await response.text()
    throw new ApiError(response.status, message || `Request failed with ${response.status}`)
  }
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T)
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = "ApiError"
  }
}

/** Pulls the server's `message` out of a failed `api` call. */
export function apiErrorMessage(cause: unknown, fallback: string): string {
  if (!(cause instanceof Error)) return fallback
  try {
    const payload = JSON.parse(cause.message) as { message?: unknown }
    if (typeof payload.message === "string") return payload.message
  } catch {
    // Fall through to the original message for non-JSON errors.
  }
  return cause.message
}

export function requestHeaders(init: RequestInit): Headers {
  const headers = new Headers(init.headers)
  if (DESKTOP_SESSION_TOKEN && !headers.has("authorization")) {
    headers.set("authorization", `Bearer ${DESKTOP_SESSION_TOKEN}`)
  }
  if (init.body != null && !headers.has("content-type")) {
    headers.set("content-type", "application/json")
  }
  return headers
}
