function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === "string" ? error : ""
}

/** Explain common manifest failures without echoing add-on URLs or their credentials. */
export function addonManifestFailureMessage(error: unknown): string {
  const message = messageOf(error)
  const status = message.match(/\bHTTP\s+(\d{3})\b/i)?.[1]

  if (status) {
    return `The add-on replied with HTTP ${status}. Verify the manifest URL and the provider's availability.`
  }
  if (
    /failed to fetch|networkerror|network request failed|load failed|error sending request|timed out/i.test(
      message,
    )
  ) {
    return "Streamspace could not reach the manifest. Check that the URL uses HTTPS and the add-on host allows browser requests from this site with CORS."
  }
  if (/manifest|json|syntax|expected value/i.test(message)) {
    return "The server replied, but the response is not a valid Stremio-compatible manifest. Check the JSON and confirm the URL ends in manifest.json."
  }
  return "The manifest could not be installed. Check its HTTPS URL, Stremio-compatible JSON, and browser CORS access."
}

/** Keep backend details and manifest URLs private in add-on management alerts. */
export function addonChangeFailureMessage(
  action: "update" | "uninstall",
  error: unknown,
): string {
  const message = messageOf(error)
  const status = message.match(/\bHTTP\s+(\d{3})\b/i)?.[1]
  const actionLabel = action === "update" ? "save add-on changes" : "uninstall this add-on"
  return status
    ? `Could not ${actionLabel} (HTTP ${status}). Try again.`
    : `Could not ${actionLabel}. Check your connection and retry.`
}

/** Explain a catalog request failure without echoing an add-on URL or error payload. */
export function catalogFailureMessage(error: unknown): string {
  const message = messageOf(error)
  const status = message.match(/\bHTTP\s+(\d{3})\b/i)?.[1]

  if (status) {
    return `The selected add-on could not load this catalog (HTTP ${status}). Check provider availability, then retry or choose another catalog.`
  }
  if (
    /failed to fetch|networkerror|network request failed|load failed|error sending request|timed out/i.test(
      message,
    )
  ) {
    return "The selected add-on could not be reached for this catalog. Check provider availability, HTTPS, and browser CORS, then retry or choose another catalog."
  }
  return "The selected add-on could not load this catalog. Retry or choose another catalog."
}

/** Keep successful provider responses visible while explaining unavailable providers. */
export function sourceProviderFailureMessage(count: number, requested = count): string {
  if (count <= 0) return ""
  if (requested > 0 && count >= requested) {
    return "None of the selected add-ons could be reached. Check provider availability, HTTPS, and browser CORS, then retry or choose another add-on."
  }
  const noun = count === 1 ? "add-on could not" : `${count} add-ons could not`
  return `${noun} be reached for this source request. Check provider availability, HTTPS, and browser CORS. Responses from reachable add-ons remain visible.`
}

export function sourceEmptyState({
  eligibleAddons,
  attemptedAddons,
  failedAddons,
  selectedAddon,
  lookupFailed,
}: {
  eligibleAddons: number
  attemptedAddons: number
  failedAddons: number
  selectedAddon: boolean
  lookupFailed: boolean
}): { title: string; description: string } {
  if (lookupFailed) {
    return {
      title: "Could not check sources",
      description: "Retry the source request or review your installed add-ons.",
    }
  }
  if (eligibleAddons === 0) {
    return {
      title: "No compatible source add-ons",
      description:
        "No enabled add-on advertises playback sources for this title. Enable or install an add-on that supports stream sources.",
    }
  }
  if (attemptedAddons > 0 && failedAddons >= attemptedAddons) {
    return {
      title: "Source add-ons unavailable",
      description:
        "None of the selected add-ons responded. Retry or choose another add-on; providers need HTTPS and browser CORS access.",
    }
  }
  if (selectedAddon) {
    return {
      title: "No sources from this add-on",
      description:
        "This add-on returned no source for this title. Choose Show all add-ons to check other sources.",
    }
  }
  if (failedAddons > 0) {
    return {
      title: "No sources found",
      description:
        "Reachable add-ons returned no source, and some providers could not be reached. Retry or change the source filter.",
    }
  }
  return {
    title: "No sources found",
    description:
      "Your add-ons responded, but none returned a source for this title. Try another episode or title.",
  }
}
