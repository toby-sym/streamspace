import { describe, expect, it } from "vitest"
import { browserPlaybackError } from "./playback-compatibility"

describe("browserPlaybackError", () => {
  it("distinguishes network failures from incompatible media", () => {
    expect(browserPlaybackError(2)).toContain("could not fetch")
    expect(browserPlaybackError(2)).toContain("CORS")
    expect(browserPlaybackError(2)).toContain("byte-range")
    expect(browserPlaybackError(3)).toContain("could not decode")
    expect(browserPlaybackError(3)).toContain("Streamspace desktop app")
    expect(browserPlaybackError(4)).toContain("not supported")
  })

  it("identifies an HTTP source blocked by an HTTPS app as mixed content", () => {
    expect(
      browserPlaybackError(2, "http://media.example/sample.mp4", "https://stream.example/"),
    ).toContain("mixed content")
  })

  it("offers the native player when the browser gives no useful error", () => {
    expect(browserPlaybackError()).toContain("Streamspace desktop app")
  })
})
