import type { Auth } from "../auth.js"
import type { Config } from "../config.js"
import type { Database } from "../db/index.js"
import type { IntegrationSync } from "../integrations/service.js"
import type { RuntimeAuthSettings } from "../instance-auth.js"
import type { JellyfinLibraryAdapter } from "../jellyfin/library.js"
import type { SeerrClient } from "../seerr/client.js"
import type { SeerrSessionRequestBoundary } from "../seerr/request-boundary.js"
import type { SeerrSessionLinkClient } from "../seerr/session-link-client.js"
import type { SeerrSessionReadClient } from "../seerr/session-client.js"

export interface RouteContext {
  auth: Auth
  authSettings: RuntimeAuthSettings
  config: Config
  db: Database
  /** Absent in route tests that build a partial context. */
  integrations?: IntegrationSync
  /** Opt-in only; absence leaves the Jellyfin route unregistered. */
  jellyfin?: JellyfinLibraryAdapter
  /** Absent unless the server operator explicitly constructs a Seerr client. */
  seerr?: SeerrClient
  /** Injectable only; no app configuration or persistent session store is wired by default. */
  seerrSessionRead?: SeerrSessionReadClient
  /** Injectable only; absent from normal startup so writes stay disabled by default. */
  seerrRequest?: SeerrSessionRequestBoundary
  /** Present only when the operator enabled the private Seerr request integration. */
  seerrSessionLink?: SeerrSessionLinkClient
}

export interface SessionUser {
  id: string
  email: string
  sessionId?: string
  sessionCreatedAt: Date
}
