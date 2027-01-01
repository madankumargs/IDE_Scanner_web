import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const checker = read("./ExtensionListChecker.tsx");
const page = read("./page.tsx");

describe("public checker surface", () => {
  it("sends the pasted list only in a POST body to a fixed endpoint", () => {
    expect(checker).toContain('fetch("/api/public/extension-list",');
    expect(checker).toContain('method: "POST"');
    expect(checker).toContain("body: JSON.stringify({ text })");
    expect(checker).not.toMatch(/localStorage|sessionStorage|console\.|trackProductEvent|trackGoogleEvent|sendFirstPartyEvent|URLSearchParams|location\./);
  });
  it("keeps the public page and registry entry disabled", () => {
    expect(page).toContain("notFound()");
    expect(read("../../PublicScanPage.tsx")).not.toContain('href="/extensions/check"');
    expect(checker).toContain("result.artifact.sha256");
    expect(checker).toContain("result.artifact.targetPlatform");
    expect(checker).toContain("Open VSX");
  });
  it("retains the existing capability policy destination for future activation", () => {
    expect(checker).not.toContain("export policy");
    expect(page).not.toContain("ExtensionListChecker");
    const workspace = read("../../TeamWorkspace.tsx");
    const policy = read("../../workspace/CapabilityGraphPanel.tsx");
    expect(workspace).toContain('["capabilities", "Capabilities"');
    expect(policy).toContain("Capability policy");
  });
});
