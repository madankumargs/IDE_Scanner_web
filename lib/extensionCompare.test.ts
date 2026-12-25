import { describe, expect, it } from "vitest";
import { parseComparisonSelections, projectComparisonColumn, compareProvenance, comparisonFromSummary } from "./extensionCompare";

const first = { id: "pub.one", version: "1.0.0", scanId: "scan-1", sha256: "a".repeat(64), registry: "vs-marketplace" };
const second = { ...first, id: "pub.two", scanId: "scan-2" };

describe("extension comparison", () => {
  it("requires exact summary identity and does not trust catalog registry as artifact identity", () => {
    const summary = { extension: { id: first.id, registry: first.registry }, version: { version: first.version },
      scan: { id: first.scanId, extension_id: first.id, version: first.version, artifact_sha256: first.sha256,
        analysis_status: "complete", capability_assessment: { matched: ["outbound_network"] } } };
    expect(comparisonFromSummary(summary, first.id, first.version, first)).toBeNull();
    const verified = { ...summary, scan: { ...summary.scan, artifact_identity: { registry: first.registry } } };
    const result = comparisonFromSummary(verified, first.id, first.version, first);
    expect(result?.column.analysisStatus).toBeNull();
    expect(result?.column.passport.categories.find(c => c.id === "secrets")?.state).toBe("unknown");
    expect(comparisonFromSummary(verified, first.id, "2.0.0", first)).toBeNull();
    expect(comparisonFromSummary(verified, first.id, first.version, { ...first, sha256: "b".repeat(64) })).toBeNull();
    expect(comparisonFromSummary(verified, first.id, first.version, { ...first, registry: "openvsx" })).toBeNull();
    expect(comparisonFromSummary(verified, first.id, first.version, { ...first, scanId: "different" })).toBeNull();
    expect(comparisonFromSummary({ ...verified, extension: { ...verified.extension, registry: "openvsx" } }, first.id)).toBeNull();
  });
  it("honors notice and explicit incomplete provider coverage", () => {
    const summary = { extension: { id: first.id, registry: first.registry }, version: { version: first.version },
      scan: { id: first.scanId, extension_id: first.id, version: first.version, artifact_sha256: first.sha256,
        artifact_identity: { registry: first.registry }, analysis_status: "complete",
        analysis_coverage: { required_providers_complete: false }, assessment_current: false,
        report_notice: { state: "corrected", public_note: "Corrected assessment" } } };
    const column = comparisonFromSummary(summary, first.id)?.column;
    expect(column?.analysisStatus).toBe("incomplete");
    expect(column?.assessmentCurrent).toBe(false);
    expect(column?.notice?.state).toBe("corrected");
  });
  it("projects public verdict, coverage and latest release without inferring missing scope", () => {
    const row = { scan_id: first.scanId, extension_id: first.id, version: first.version, artifact_sha256: first.sha256, registry: first.registry };
    const column = projectComparisonColumn(first, { ...row, decision: "review", coverage_percent: 75, latest_version: "2.0.0", analysis_status: "incomplete" });
    expect(column.verdict).toBe("review");
    expect(column.coveragePercent).toBe(75);
    expect(column.analysisStatus).toBe("incomplete");
    expect(column.freshness).toEqual({ state: "newer_available", latestVersion: "2.0.0" });
    expect(projectComparisonColumn(first, { ...row, latest_version: "2.0.0-beta" }).freshness.state).toBe("different_latest");
    const unknown = projectComparisonColumn(first, { ...row, coverage_percent: null });
    expect(unknown.verdict).toBeNull();
    expect(unknown.coveragePercent).toBeNull();
    expect(unknown.analysisStatus).toBeNull();
    expect(unknown.freshness.state).toBe("unknown");
  });
  it("warns separately about differing and missing scanner provenance", () => {
    expect(compareProvenance([{ scannerBuild: "a", rulesetVersion: "r" }, { scannerBuild: "b", rulesetVersion: null }]))
      .toEqual(["Scanner builds differ.", "Ruleset provenance is incomplete."]);
  });
  it("preserves selection order and rejects duplicate extension IDs regardless of casing", () => {
    expect(parseComparisonSelections([JSON.stringify(second), JSON.stringify(first)])).toEqual([second, first]);
    expect(() => parseComparisonSelections([JSON.stringify(first), JSON.stringify({ ...first, id: "PUB.ONE" })])).toThrow();
  });
  it("rejects unpinned, oversized and malformed selections", () => {
    for (const values of [[JSON.stringify(first)], ["{", JSON.stringify(second)], [JSON.stringify({ ...first, scanId: "" }), JSON.stringify(second)], Array(4).fill(JSON.stringify(first))]) {
      expect(() => parseComparisonSelections(values)).toThrow();
    }
  });
  it("rejects a different scan or artifact instead of substituting it", () => {
    expect(() => projectComparisonColumn(first, { scan_id: "other", extension_id: "pub.one", version: "1.0.0", artifact_sha256: first.sha256 })).toThrow();
    expect(() => projectComparisonColumn(first, { scan_id: first.scanId, extension_id: first.id, version: first.version, artifact_sha256: "b".repeat(64) })).toThrow();
  });
  it("shows public matches as observed and missing capabilities as unknown", () => {
    const column = projectComparisonColumn(first, { scan_id: first.scanId, extension_id: first.id, version: first.version, artifact_sha256: first.sha256, registry: first.registry, capability_assessment: { matched: ["outbound_network"] }, coverage_percent: 100 });
    expect(column.passport.categories.find(c => c.id === "network")?.state).toBe("observed");
    expect(column.passport.categories.find(c => c.id === "secrets")?.state).toBe("unknown");
  });
});
