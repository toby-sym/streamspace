export function displayBuildVersion(value?: string): string {
  const version = value?.trim()
  return !version || /^development$/i.test(version) ? "Development build" : version
}

export function displayBuildRevision(value?: string): string {
  const revision = value?.trim()
  if (!revision || !/^[\da-f]{7,40}$/i.test(revision)) return "Unavailable"
  return revision.slice(0, 12).toLowerCase()
}

export const CLIENT_BUILD_VERSION = displayBuildVersion(import.meta.env.VITE_RELEASE_VERSION)
export const CLIENT_BUILD_REVISION = displayBuildRevision(import.meta.env.VITE_RELEASE_REVISION)
