const NATIVE_HLS_MIME_TYPES = ["application/vnd.apple.mpegurl", "application/x-mpegURL"]

/** Use the browser's native HLS implementation when it explicitly advertises support. */
export function supportsNativeHls(media: Pick<HTMLMediaElement, "canPlayType">): boolean {
  return NATIVE_HLS_MIME_TYPES.some((mimeType) => {
    const support = media.canPlayType(mimeType)
    return support === "maybe" || support === "probably"
  })
}
