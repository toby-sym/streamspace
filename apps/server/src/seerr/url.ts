import { parseTrustedHttpUrl } from "../url-security.js"

export function parseSeerrUrl(value: string, allowPrivateComposeHttp = false): URL {
  if (allowPrivateComposeHttp && value === "http://seerr:5055") return new URL(value)
  return parseTrustedHttpUrl(value, "Seerr URL")
}
