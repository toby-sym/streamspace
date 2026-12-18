export function browserPlaybackError(code?: number, sourceUrl?: string, pageUrl?: string): string {
  if (code === 2 && isMixedContent(sourceUrl, pageUrl)) {
    return "This source uses HTTP while Streamspace is loaded over HTTPS, so the browser may block it as mixed content. Retry with an HTTPS source that allows this site, or choose another source."
  }

  switch (code) {
    case 1:
      return "Playback was interrupted. Retry this source or choose another source."
    case 2:
      return "The browser could not fetch this stream. Check that its host is reachable, allows this site with CORS, and supports byte ranges for seeking. Retry this source or choose another source."
    case 3:
      return "The browser could not decode this stream's container or codecs. Retry this source or choose another source in a browser-compatible format."
    case 4:
      return "The browser could not open this source. It may be unavailable or use a format this browser cannot play. Retry this source or choose another source; browser support depends on the container and codecs."
    default:
      return "The browser could not play this stream. Retry this source or choose another source."
  }
}

function isMixedContent(sourceUrl?: string, pageUrl?: string): boolean {
  if (!sourceUrl || !pageUrl) return false
  try {
    return (
      new URL(pageUrl).protocol === "https:" && new URL(sourceUrl, pageUrl).protocol === "http:"
    )
  } catch {
    return false
  }
}
