import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");

describe("release comparison surface", () => {
  it("frames comparison as an exact-release workflow", () => {
    expect(page).toContain("Release comparison");
    expect(page).toContain("Comparison baseline");
    expect(page).toContain("Release to inspect");
    expect(page).toContain("Both versions need a completed scan");
  });

  it("keeps evidence links attached to both releases", () => {
    expect(page).toContain("Open scan report");
    expect(page).toContain("Same scanner baseline");
    expect(page).toContain("Not comparable yet");
  });
});
