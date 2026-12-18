/** Hands a direct stream to the native client's external player, when available. */
export async function openInExternalPlayer(url: string, title: string): Promise<void> {
  const desktop = window.__CONDUIT_ELECTRON__
  if (desktop?.openInExternalPlayer) return desktop.openInExternalPlayer(url, title)
  throw new Error("External playback is unavailable in this client.")
}
