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
  it("discloses registry ambiguity and links to the existing capability policy surface", () => {
    expect(page).toContain("does not distinguish VS Code Marketplace from Open VSX");
    expect(page).toContain('href="/workspace?view=capabilities"');
    const workspace = read("../../TeamWorkspace.tsx");
    const policy = read("../../workspace/CapabilityGraphPanel.tsx");
    expect(workspace).toContain('["capabilities", "Capabilities"');
    expect(policy).toContain("Capability policy");
  });
});
