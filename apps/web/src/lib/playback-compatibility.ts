export function browserPlaybackError(code?: number, sourceUrl?: string, pageUrl?: string): string {
  if (code === 2 && isMixedContent(sourceUrl, pageUrl)) {
    return "This source uses HTTP while this app is loaded over HTTPS, so the browser may block it as mixed content. Use an HTTPS source that allows this site with CORS."
  }

  switch (code) {
    case 1:
      return "Playback was interrupted. Try the stream again."
    case 2:
      return "The browser could not fetch this stream. Check that its host is reachable over HTTPS and allows this site with CORS. Without byte-range support, seeking may also fail."
    case 3:
      return "The browser could not decode this stream's container or codecs. Try another stream or use the Streamspace desktop app, which supports more media formats."
    case 4:
      return "This stream is not supported by the browser. Try another stream or use the Streamspace desktop app, which supports more media formats."
    default:
      return "The browser could not play this stream. Try another stream or use the Streamspace desktop app."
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
