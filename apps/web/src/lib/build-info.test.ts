import { describe, expect, it } from "vitest"
import { displayBuildRevision, displayBuildVersion } from "./build-info"

describe("displayBuildVersion", () => {
  it("uses the version passed from release build metadata", () => {
    expect(displayBuildVersion("0.2.0")).toBe("0.2.0")
  })

  it("shows a development label when release metadata is not configured", () => {
    expect(displayBuildVersion(undefined)).toBe("Development build")
    expect(displayBuildVersion("development")).toBe("Development build")
    expect(displayBuildVersion("  ")).toBe("Development build")
  })
})

describe("displayBuildRevision", () => {
  it("shows a short revision supplied by release build metadata", () => {
    expect(displayBuildRevision("abcdef1234567890abcdef1234567890abcdef12")).toBe("abcdef123456")
  })

  it("uses a safe fallback when revision metadata is unavailable or malformed", () => {
    expect(displayBuildRevision(undefined)).toBe("Unavailable")
    expect(displayBuildRevision("development")).toBe("Unavailable")
    expect(displayBuildRevision("private-value")).toBe("Unavailable")
  })
})
