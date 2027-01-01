import { describe, expect, it } from "vitest";
import { comparisonFromMembership, parseComparisonSelections, compareProvenance, type ComparisonSelection } from "./extensionCompare";
const pin: ComparisonSelection = { id: "pub.one", version: "1.0.0", scanId: "scan-1", sha256: "a".repeat(64), registry: "vs-marketplace", platform: "linux-x64" };
const row = { extension_id: pin.id, version: pin.version, scan_id: pin.scanId, artifact_sha256: pin.sha256,
  registry: pin.registry, artifact_identity: { registry: pin.registry, target_platform: pin.platform },
  decision: "allow", coverage_percent: 100, required_providers_complete: true, assessment_current: true,
  capability_assessment: { matched: ["outbound_network"] } };
describe("public comparison membership", () => {
  it("selects an exact same-version historical row without substituting its replacement", () => {
    const replacement = { ...row, scan_id: "scan-2", artifact_sha256: "b".repeat(64) };
    const result = comparisonFromMembership([replacement, row], pin.id, pin.version, pin);
    expect(result[0].selection).toEqual(pin);
    expect(result[0].column.assessmentCurrent).toBe(false);
    expect(result[0].column.passport.categories.find(c => c.id === "secrets")?.state).toBe("unknown");
    expect(comparisonFromMembership([replacement], pin.id, pin.version, pin)).toEqual([]);
    expect(comparisonFromMembership([row, row], pin.id, pin.version, pin)).toEqual([]);
  });
  it("rejects conflicting provider, platform, digest and negative identity", () => {
    for (const change of [{ registry: "openvsx" }, { target_platform: "win32-x64" },
      { artifact_identity: { ...row.artifact_identity, verified: false } },
      { artifact_identity: { ...row.artifact_identity, sha256: "b".repeat(64) } }])
      expect(comparisonFromMembership([{ ...row, ...change }], pin.id, pin.version, pin)).toEqual([]);
    for (const change of [{ registry: "openvsx" }, { platform: "win32-x64" }, { sha256: "b".repeat(64) }, { scanId: "other" }])
      expect(comparisonFromMembership([row], pin.id, pin.version, { ...pin, ...change })).toEqual([]);
  });
  it("retains correction and withdrawal as historical, even with clear notice", () => {
    for (const state of ["corrected", "withdrawn", "resolved"]) {
      const result = comparisonFromMembership([{ ...row, report_notice: { state, public_note: "Notice" } }], pin.id, pin.version, pin);
      expect(result[0].column.notice?.state).toBe(state);
      expect(result[0].column.assessmentCurrent).toBe(false);
    }
  });
  it("rejects incomplete and duplicate pins and warns on provenance differences", () => {
    const other = { ...pin, id: "pub.two", scanId: "scan-2" };
    expect(parseComparisonSelections([JSON.stringify(pin), JSON.stringify(other)])).toEqual([pin, other]);
    for (const bad of [{ ...other, platform: "" }, { ...other, registry: "unknown" }, { ...other, sha256: "" }, { ...other, id: "PUB.ONE" }])
      expect(() => parseComparisonSelections([JSON.stringify(pin), JSON.stringify(bad)])).toThrow();
    expect(compareProvenance([{ scannerBuild: "a", rulesetVersion: "r" }, { scannerBuild: "b", rulesetVersion: null }]))
      .toEqual(["Scanner builds differ.", "Ruleset provenance is incomplete."]);
  });
});
