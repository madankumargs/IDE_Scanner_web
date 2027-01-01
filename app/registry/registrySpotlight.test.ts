import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PublicInventoryItem } from "@/lib/productData";
import { publishedAnalysisAge, selectPublishedSpotlight } from "./registrySpotlight";
import ExtensionRegistryPage from "../PublicScanPage";

const scanId = "1f487965-936e-458a-ba26-0b5e74366646";
const exactHref = `/extensions/Publisher.Extension/versions/2.8.53%2Bbuild/scans/${scanId}`;
function report(overrides: Partial<PublicInventoryItem> = {}): PublicInventoryItem {
  return {
    scan_id: scanId,
    extension_id: "Publisher.Extension",
    version: "2.8.53+build",
    display_name: "Example extension",
    severity: "HIGH",
    decision: "review",
    public_outcome: "investigate",
    decision_basis: "correlated",
    evidence_confidence: "high",
    scanned_at: "2026-09-30T00:00:00Z",
    coverage_percent: 100,
    decision_reason: "Published finding requires manual verification.",
    publisher: "Publisher",
    publisher_verified: false,
    description: "",
    icon_url: "",
    risk_score: 45,
    malware_score: 0,
    artifact_sha256: "a".repeat(64),
    provenance_tier: "",
    expected_profile_id: "",
    capability_assessment: {},
    scanner_build: "scanner",
    ruleset_version: "rules",
    score_schema_version: "score",
    ...overrides,
  };
}

const { loadPublicCatalog } = vi.hoisted(() => ({ loadPublicCatalog: vi.fn() }));
vi.mock("@/lib/publicCatalogLoader", () => ({ loadPublicCatalog }));
vi.mock("@/lib/publicMetrics", () => ({ getPublicMetrics: async () => ({}) }));
vi.mock("@/app/ExtensionSearch", () => ({ default: () => null }));
vi.mock("@/app/InventoryClient", () => ({ default: () => null }));

async function renderRegistry(items: PublicInventoryItem[]) {
  loadPublicCatalog.mockResolvedValueOnce({
    inventory: { items, totals: { extensions: items.length, releases: items.length, review: 1, blocked: 0, lastScannedAt: "2026-09-30T00:00:00Z" } },
    historyCount: items.length, discoveryCandidates: [], result: { items, matches: items.length, total: items.length, pages: 1, page: 1 },
  });
  return renderToStaticMarkup(await ExtensionRegistryPage({ searchParams: Promise.resolve({}) }));
}

describe("registry published spotlight", () => {
  it("pins both featured report links to the displayed version and scan and labels a completed REVIEW", async () => {
    const html = await renderRegistry([report()]);
    expect(html.split(`href="${exactHref}"`)).toHaveLength(3);
    expect(html).toContain("Review required");
    expect(html).not.toContain("Analysis pending");
    expect(html).toContain("Publisher.Extension@2.8.53+build");
    expect(html).toContain("Published finding requires manual verification.");
    expect(html).toContain("Last published analysis");
    expect(html).not.toContain("Last public refresh");
  });

  it("does not promote incomplete rows or create a profile fallback when exact evidence is missing", async () => {
    const html = await renderRegistry([
      report({ decision: "incomplete" }),
      report({ public_outcome: "incomplete" }),
      report({ scan_id: "" }),
      report({ version: "latest" }),
      report({ artifact_sha256: "" }),
    ]);
    expect(html).not.toContain("Featured report");
    expect(html).not.toContain("Open the full report");
    expect(html).not.toContain(exactHref);
  });

  it("prefers a completed review and describes a completed allow without implied approval", () => {
    const analyzed = report({ decision: "allow", public_outcome: "clear" });
    expect(selectPublishedSpotlight([analyzed, report()])).toMatchObject({ href: exactHref, label: "Review required", needsReview: true });
    expect(selectPublishedSpotlight([analyzed])).toMatchObject({ label: "Analyzed", needsReview: false });
  });

  it("labels old publication as stale without calling discovery unhealthy, and handles missing dates", () => {
    const now = Date.parse("2026-12-11T00:00:00Z");
    expect(publishedAnalysisAge("2026-09-30T00:00:00Z", now)).toEqual({ label: "Stale · 72d ago", recent: false });
    expect(publishedAnalysisAge("2026-12-10T23:00:00Z", now)).toEqual({ label: "1h ago", recent: true });
    expect(publishedAnalysisAge(null, now)).toEqual({ label: "Awaiting data", recent: false });
    expect(publishedAnalysisAge("invalid", now)).toEqual({ label: "Awaiting data", recent: false });
  });
});
