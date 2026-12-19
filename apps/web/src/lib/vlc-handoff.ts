/**
 * Build VLC for iOS's explicit stream handoff URL for the currently selected
 * HTTP(S) media URL. Keep the original URL intact because signed query strings
 * can be required by the source. Never include app credentials or headers.
 */
export function vlcStreamHandoffUrl(mediaUrl: string): string | undefined {
  try {
    const parsed = new URL(mediaUrl)
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password
    ) {
      return undefined
    }

    const query = new URLSearchParams({ url: mediaUrl })
    return `vlc-x-callback://x-callback-url/stream?${query.toString()}`
  } catch {
    return undefined
  }
}

/** Return the original eligible URL for an explicit clipboard fallback. */
export function directVlcMediaUrl(mediaUrl: string): string | undefined {
  try {
    const parsed = new URL(mediaUrl)
    return (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      !parsed.username &&
      !parsed.password
      ? mediaUrl
      : undefined
  } catch {
    return undefined
  }
}
