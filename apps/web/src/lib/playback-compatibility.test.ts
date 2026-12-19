import { describe, expect, it } from "vitest"
import { browserPlaybackError } from "./playback-compatibility"

describe("browserPlaybackError", () => {
  it("distinguishes network failures from incompatible media", () => {
    expect(browserPlaybackError(2)).toContain("could not fetch")
    expect(browserPlaybackError(2)).toContain("CORS")
    expect(browserPlaybackError(2)).toContain("byte ranges")
    expect(browserPlaybackError(3)).toContain("could not decode")
    expect(browserPlaybackError(4)).toContain("could not open this source")
    expect(browserPlaybackError(4)).toContain("may be unavailable")
    expect(browserPlaybackError(3)).toMatch(/choose another source/i)
    expect(browserPlaybackError(4)).toMatch(/choose another source/i)
    expect(browserPlaybackError(4)).toMatch(/retry this source/i)
    expect(browserPlaybackError(3)).not.toContain("desktop")
    expect(browserPlaybackError(4)).not.toContain("desktop")
  })

  it("identifies an HTTP source blocked by an HTTPS app as mixed content", () => {
    expect(
      browserPlaybackError(2, "http://media.example/sample.mp4", "https://stream.example/"),
    ).toContain("mixed content")
  })

  it("keeps mixed-content context when the browser reports an unsupported-source error", () => {
    const message = browserPlaybackError(
      4,
      "http://media.example/private/sample.mkv",
      "https://stream.example/",
    )

    expect(message).toContain("upgrade it to HTTPS")
    expect(message).toContain("source host must support HTTPS")
    expect(message).toContain("may also reject the format")
    expect(message).toContain("choose another source")
    expect(message).not.toContain("media.example")
    expect(message).not.toContain("private")
  })

  it("does not call a decode failure mixed content just because the source URL uses HTTP", () => {
    expect(
      browserPlaybackError(3, "http://media.example/sample.mp4", "https://stream.example/"),
    ).toContain("could not decode")
  })

  it("offers browser recovery when the browser gives no useful error", () => {
    expect(browserPlaybackError()).toContain("Retry this source")
    expect(browserPlaybackError()).toMatch(/choose another source/i)
    expect(browserPlaybackError()).not.toContain("desktop")
  })
})
