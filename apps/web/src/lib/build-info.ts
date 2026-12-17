export function displayBuildVersion(value?: string): string {
  const version = value?.trim()
  return !version || /^development$/i.test(version) ? "Development build" : version
}

export const CLIENT_BUILD_VERSION = displayBuildVersion(import.meta.env.VITE_RELEASE_VERSION)
