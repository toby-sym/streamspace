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

/** Keep successful results visible while explaining why one or more providers are missing. */
export function sourceProviderFailureMessage(count: number): string {
  if (count <= 0) return ""
  const noun = count === 1 ? "add-on could not" : `${count} add-ons could not`
  return `${noun} be reached for this source request. Check provider availability, HTTPS, and browser CORS access. Results from other add-ons remain available.`
}
