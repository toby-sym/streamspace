import { describe, expect, it } from "vitest"
import { displayBuildVersion } from "./build-info"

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
