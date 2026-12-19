import { describe, expect, it } from "vitest"
import { directVlcMediaUrl, vlcStreamHandoffUrl } from "./vlc-handoff"

describe("VLC stream handoff", () => {
  it("encodes the selected direct URL without changing its signed query", () => {
    const source = "https://media.fixture.invalid/episode.m3u8?sig=a%2Fb%2Bc&expires=123"
    const handoff = vlcStreamHandoffUrl(source)

    expect(handoff).toBeTruthy()
    const parsedHandoff = new URL(handoff!)
    expect(parsedHandoff.protocol).toBe("vlc-x-callback:")
    expect(parsedHandoff.hostname).toBe("x-callback-url")
    expect(parsedHandoff.pathname).toBe("/stream")
    expect(parsedHandoff.searchParams.get("url")).toBe(source)
    expect(directVlcMediaUrl(source)).toBe(source)
  })

  it.each([
    "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
    "blob:https://streamspace.fixture.invalid/1234",
    "file:///private/video.mp4",
    "https://user:password@media.fixture.invalid/video.mp4",
    "not a URL",
  ])("rejects non-direct or credential-bearing source %s", (source) => {
    expect(vlcStreamHandoffUrl(source)).toBeUndefined()
    expect(directVlcMediaUrl(source)).toBeUndefined()
  })
})
