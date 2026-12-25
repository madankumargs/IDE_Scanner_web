import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CatalogExtension } from "@/lib/productData";
import { findMarketplaceRemovalHistory } from "@/lib/marketplaceRemovals";
import PublicSecuritySummary from "@/app/PublicSecuritySummary";
import ExtensionPage from "./[id]/page";

const id = "farinamfoghi.data-science-notebook-assist";
const { summary } = vi.hoisted(() => ({ summary: vi.fn() }));
vi.mock("@/lib/productData", () => ({
  getPublicVersionSummary: summary,
  getPublicInventory: async () => null,
}));
vi.mock("@/app/WatchExtension", () => ({ default: () => null }));
vi.mock("@/app/ProfileReadme", () => ({ default: () => null }));
vi.mock("@/app/DeepScanButton", () => ({ default: () => null }));

const extension = (registry: string, extensionId = id) => ({
  id: extensionId, display_name: "Fixture", name: "data-science-notebook-assist",
  publisher: "farinamfoghi", registry, icon_url: "", publisher_verified: false,
  installs: 0, rating: 0, latest_version: "1.0.0",
}) as CatalogExtension;
const versions = [{ version: "1.0.0", is_latest: true }];
function expectHistory(html: string) {
  expect(html).toContain("VS Marketplace removal history");
  expect(html).toMatch(/datetime="2026-12-14"/i);
  expect(html).toContain("for Malware");
  expect(html).toContain("not a GuardRails scan verdict");
  expect(html).toContain("does not identify affected versions or establish whether the listing is currently available");
  expect(html).toContain(`href="/registry/removed?q=${id}"`);
}
describe("Marketplace listing history on public extension surfaces", () => {
  it("matches exact identity case-insensitively; never attributes a VS Marketplace event to Open VSX or unknown source", () => {
    expect(findMarketplaceRemovalHistory(id.toUpperCase(), "vs-marketplace")).toEqual([{ id, date: "2026-12-14", reason: "Malware" }]);
    expect(findMarketplaceRemovalHistory(id + "-other", "vs-marketplace")).toEqual([]);
    expect(findMarketplaceRemovalHistory(id, "openvsx")).toEqual([]);
    expect(findMarketplaceRemovalHistory(id, undefined)).toEqual([]);
    expect(findMarketplaceRemovalHistory("lazowskianton.buildsmith", "vs-marketplace")).toHaveLength(2);
  });
  it("renders source history on the actual public profile", async () => {
    summary.mockResolvedValueOnce({ extension: extension("vs-marketplace"), versions, scan: null });
    expectHistory(renderToStaticMarkup(await ExtensionPage({ params: Promise.resolve({ id }) })));
  });
  it("does not misattribute a fallback Open VSX profile", async () => {
    summary.mockResolvedValueOnce({ extension: extension("openvsx"), versions, scan: null });
    const html = renderToStaticMarkup(await ExtensionPage({ params: Promise.resolve({ id }) }));
    expect(html).not.toContain("Microsoft recorded a listing removal");
  });
  it("renders source history on the public version summary without changing its scan outcome", () => {
    const html = renderToStaticMarkup(createElement(PublicSecuritySummary, {
      extension: extension("vs-marketplace"), version: "1.0.0", versions, scan: null, signedIn: false,
    }));
    expectHistory(html);
    expect(html).toContain("Not analyzed yet");
  });
  it.each([["openvsx", id], ["unknown", id], ["vs-marketplace", id + "-other"]])("omits unrelated history for %s %s", (registry, extensionId) => {
    const html = renderToStaticMarkup(createElement(PublicSecuritySummary, {
      extension: extension(registry, extensionId), version: "1.0.0", versions, scan: null, signedIn: false,
    }));
    expect(html).not.toContain("Microsoft recorded a listing removal");
    expect(html).toContain("Not analyzed yet");
  });
});
