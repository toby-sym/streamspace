import { describe, expect, it, vi } from "vitest"
import { supportsNativeHls } from "./native-hls"

describe("native HLS capability", () => {
  it.each(["maybe", "probably"] as const)(
    "uses native playback when the browser reports %s",
    (support) => {
      const canPlayType = vi.fn((mimeType: string) =>
        mimeType === "application/vnd.apple.mpegurl" ? support : "",
      )

      expect(supportsNativeHls({ canPlayType })).toBe(true)
      expect(canPlayType).toHaveBeenCalledWith("application/vnd.apple.mpegurl")
    },
  )

  it("accepts the alternate HLS MIME type when it is the one supported", () => {
    const canPlayType = vi.fn((mimeType: string) =>
      mimeType === "application/x-mpegURL" ? "maybe" : "",
    )

    expect(supportsNativeHls({ canPlayType })).toBe(true)
    expect(canPlayType).toHaveBeenNthCalledWith(1, "application/vnd.apple.mpegurl")
    expect(canPlayType).toHaveBeenNthCalledWith(2, "application/x-mpegURL")
  })

  it("leaves HLS.js available when neither HLS MIME type is supported", () => {
    const canPlayType = vi.fn((_mimeType: string): CanPlayTypeResult => "")

    expect(supportsNativeHls({ canPlayType })).toBe(false)
    expect(canPlayType).toHaveBeenCalledWith("application/vnd.apple.mpegurl")
    expect(canPlayType).toHaveBeenCalledWith("application/x-mpegURL")
  })
})
