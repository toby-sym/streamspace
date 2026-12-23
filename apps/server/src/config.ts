import { createHash } from "node:crypto"
import { parseTrustedHttpUrl } from "./url-security.js"
import type { JellyfinProfileGrant } from "./jellyfin/library.js"

export type BootstrapMode = "setup-token" | "first-user" | "manual"

export interface Config {
  databaseUrl: string
  authSecret: string
  authUrl: string
  addonEncryptionKey: Buffer
  webOrigin: string
  port: number
  bootstrapMode: BootstrapMode
  bootstrapToken?: string
  trustProxy: boolean
  /** Trakt app client id. Needed before profiles can connect Trakt. */
  traktClientId?: string
  /** Only apps registered before Trakt stopped issuing secrets have one. */
  traktClientSecret?: string
  /** Simkl AUTH V2 client id. Needed before profiles can connect Simkl. */
  simklClientId?: string
  /** Disabled unless URL, library, and per-profile server-side grants are all configured. */
  jellyfin?: {
    url: string
    libraryId: string
    profileGrants: Record<string, JellyfinProfileGrant>
    allowPrivateComposeHttp: boolean
  }
  /** Safe category only; raw optional integration settings are never retained for logs. */
  jellyfinSetupIssue?: "incomplete" | "invalid"
  /** Seerr profile sessions and request routes are absent unless explicitly enabled. */
  seerr?: {
    url: string
    allowPrivateComposeHttp: boolean
  }
  seerrSetupIssue?: "incomplete" | "invalid"
}

export const DESKTOP_ORIGINS = [
  "conduit://localhost",
]

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = required(env, "DATABASE_URL")
  const authSecret = required(env, "BETTER_AUTH_SECRET")
  const production = env.NODE_ENV === "production"
  const authUrl = runtimeHttpUrl(required(env, "BETTER_AUTH_URL"), "BETTER_AUTH_URL", production)
  const webOrigin = runtimeHttpUrl(env.WEB_ORIGIN ?? "http://localhost:5173", "WEB_ORIGIN", production)
  const port = Number.parseInt(env.PORT ?? "3000", 10)
  const encryptionValue = required(env, "ADDON_ENCRYPTION_KEY")
  const addonEncryptionKey = parseEncryptionKey(encryptionValue)
  const bootstrapMode = parseBootstrapMode(env.CONDUIT_BOOTSTRAP_MODE)
  const bootstrapToken = env.CONDUIT_BOOTSTRAP_TOKEN?.trim()
  const trustProxy = parseBoolean(env.TRUST_PROXY ?? "false", "TRUST_PROXY")
  const traktClientId = env.TRAKT_CLIENT_ID?.trim() || undefined
  const traktClientSecret = env.TRAKT_CLIENT_SECRET?.trim() || undefined
  const simklClientId = env.SIMKL_CLIENT_ID?.trim() || undefined
  const jellyfinUrl = env.STREAMSPACE_JELLYFIN_URL?.trim() || undefined
  const jellyfinLibraryId = env.STREAMSPACE_JELLYFIN_LIBRARY_ID?.trim() || undefined
  const jellyfinGrantsJson = env.STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON?.trim() || undefined
  const jellyfinPrivateHttpValue = env.STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP?.trim() ?? "false"
  const jellyfinPrivateHttpValid = jellyfinPrivateHttpValue === "true" || jellyfinPrivateHttpValue === "false"
  const jellyfinPrivateHttp = jellyfinPrivateHttpValue === "true"
  const jellyfinRequested = Boolean(jellyfinUrl || jellyfinLibraryId || jellyfinGrantsJson)
  let jellyfin: Config["jellyfin"]
  let jellyfinSetupIssue: Config["jellyfinSetupIssue"]
  if (!jellyfinPrivateHttpValid) {
    jellyfinSetupIssue = "invalid"
  } else if (jellyfinRequested) {
    if (!jellyfinUrl || !jellyfinLibraryId || !jellyfinGrantsJson) {
      jellyfinSetupIssue = "incomplete"
    } else {
      try {
        // Validate as a trusted HTTPS/loopback target here. The adapter separately
        // permits only the exact private Compose service URL when explicitly opted in.
        if (!(jellyfinPrivateHttp && jellyfinUrl === "http://jellyfin:8096")) {
          parseTrustedHttpUrl(jellyfinUrl, "Jellyfin URL")
        }
        jellyfin = {
          url: jellyfinUrl,
          libraryId: jellyfinLibraryId,
          profileGrants: parseJellyfinProfileGrants(jellyfinGrantsJson),
          allowPrivateComposeHttp: jellyfinPrivateHttp,
        }
      } catch {
        // Optional integration errors must not take down ordinary Streamspace.
        // Keep only a fixed category and disable the adapter.
        jellyfinSetupIssue = "invalid"
      }
    }
  } else if (jellyfinPrivateHttp) {
    jellyfinSetupIssue = "incomplete"
  }

  const seerrUrl = env.STREAMSPACE_SEERR_URL?.trim() || undefined
  const seerrEnabledValue = env.STREAMSPACE_SEERR_REQUESTS_ENABLED?.trim() ?? "false"
  const seerrPrivateHttpValue = env.STREAMSPACE_SEERR_ALLOW_PRIVATE_COMPOSE_HTTP?.trim() ?? "false"
  const seerrFlagsValid = ["true", "false"].includes(seerrEnabledValue) &&
    ["true", "false"].includes(seerrPrivateHttpValue)
  const seerrEnabled = seerrEnabledValue === "true"
  const seerrPrivateHttp = seerrPrivateHttpValue === "true"
  let seerr: Config["seerr"]
  let seerrSetupIssue: Config["seerrSetupIssue"]
  if (!seerrFlagsValid) {
    seerrSetupIssue = "invalid"
  } else if (seerrEnabled) {
    if (!seerrUrl) {
      seerrSetupIssue = "incomplete"
    } else {
      try {
        if (!(seerrPrivateHttp && seerrUrl === "http://seerr:5055")) {
          parseTrustedHttpUrl(seerrUrl, "Seerr URL")
        }
        seerr = { url: seerrUrl, allowPrivateComposeHttp: seerrPrivateHttp }
      } catch {
        seerrSetupIssue = "invalid"
      }
    }
  } else if (seerrPrivateHttp) {
    seerrSetupIssue = "incomplete"
  }

  if (bootstrapMode === "setup-token" && !bootstrapToken) {
    throw new Error("CONDUIT_BOOTSTRAP_TOKEN is required when CONDUIT_BOOTSTRAP_MODE is setup-token")
  }

  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be a valid TCP port")
  }

  return {
    databaseUrl,
    authSecret,
    authUrl,
    addonEncryptionKey,
    webOrigin,
    port,
    bootstrapMode,
    bootstrapToken,
    trustProxy,
    traktClientId,
    traktClientSecret,
    simklClientId,
    jellyfin,
    jellyfinSetupIssue,
    seerr,
    seerrSetupIssue,
  }
}

function parseJellyfinProfileGrants(value: string): Record<string, JellyfinProfileGrant> {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error("STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON must be valid JSON")
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Jellyfin profile grants must be a JSON object")
  }
  const grants: Record<string, JellyfinProfileGrant> = {}
  const usedUserIds = new Set<string>()
  for (const [profileId, grant] of Object.entries(parsed)) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(profileId)) {
      throw new Error("Jellyfin grant keys must be Streamspace profile UUIDs")
    }
    if (!grant || typeof grant !== "object" || Array.isArray(grant)) {
      throw new Error("Each Jellyfin profile grant must contain a user ID and token")
    }
    const candidate = grant as Record<string, unknown>
    const userId = candidate.userId
    const accessToken = candidate.accessToken
    if (
      typeof userId !== "string" ||
      !/^[A-Za-z0-9-]{1,128}$/.test(userId) ||
      typeof accessToken !== "string" ||
      !/^[A-Za-z0-9._~-]{16,512}$/.test(accessToken)
    ) {
      throw new Error("Each Jellyfin profile grant must contain a valid user ID and token")
    }
    if (usedUserIds.has(userId)) {
      throw new Error("Each Streamspace profile must map to a distinct Jellyfin user")
    }
    usedUserIds.add(userId)
    grants[profileId] = { userId, accessToken }
  }
  if (Object.keys(grants).length === 0) {
    throw new Error("At least one Jellyfin profile grant is required")
  }
  return grants
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim()
  if (!value) {
    throw new Error(`${key} is required`)
  }
  return value
}

function parseEncryptionKey(value: string): Buffer {
  if (/^[a-fA-F0-9]{64}$/.test(value)) {
    return Buffer.from(value, "hex")
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("ADDON_ENCRYPTION_KEY must contain exactly 64 hexadecimal characters")
  }

  return createHash("sha256").update(value).digest()
}

function parseBootstrapMode(value: string | undefined): BootstrapMode {
  const mode = value ?? "first-user"
  switch (mode) {
    case "setup-token":
    case "first-user":
    case "manual":
      return mode
    default:
      throw new Error("CONDUIT_BOOTSTRAP_MODE must be setup-token, first-user, or manual")
  }
}

function parseBoolean(value: string, key: string): boolean {
  if (value === "true") return true
  if (value === "false") return false
  throw new Error(`${key} must be true or false`)
}

function runtimeHttpUrl(value: string, label: string, production: boolean): string {
  try {
    const url = new URL(value)
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error()
    if (production) parseTrustedHttpUrl(value, label)
    return value
  } catch {
    throw new Error(
      production
        ? `${label} must use HTTPS in production (HTTP is allowed only for loopback development)`
        : `${label} must be a valid HTTP or HTTPS URL`,
    )
  }
}
