import { describe, expect, it } from "vitest";
import { completeFrozenEvidence } from "./frozenEvidence";
import { benchmarkRows } from "@/lib/websiteBenchmarkRows";
import { immutableScanPath, type ReproducibleBenchmarkRow } from "@/lib/benchmarkEvidence";

const frozen = benchmarkRows[0];
const exact: ReproducibleBenchmarkRow = {
  ...frozen,
  scan: {
    id: "fixture-published-scan",
    public_outcome: "allow",
    decision: "allow",
    decision_reason: "fixture",
    artifact_sha256: frozen.sha256,
    scanner_build: "fixture-build",
    policy_version: "fixture-policy",
    ruleset_version: "fixture-rules",
    coverage_percent: 100,
    scanned_at: "2026-09-30T00:00:00Z",
    score_schema_version: "fixture-score",
    severity: "INFO",
    malware_score: 0,
    risk_score: 0,
    analysis_status: "complete",
    analysis_coverage_status: "complete",
    required_providers_complete: true,
    executable_file_coverage_percent: 100,
  },
};

describe("completeFrozenEvidence", () => {
  it("restores all 30 immutable public identities with no report or verdict when mirror rows are absent", () => {
    const result = completeFrozenEvidence([]);
    expect(result).toEqual({
      rows: benchmarkRows.map((row) => ({ ...row, scan: null })),
      published: 0,
      awaiting: 30,
    });
    expect(result.rows.every((row) => immutableScanPath(row) === null)).toBe(true);
  });

  it("preserves a uniquely matching canonical scan and exact link from partial attested evidence", () => {
    const result = completeFrozenEvidence([exact]);
    expect(result.published).toBe(1);
    expect(result.awaiting).toBe(29);
    expect(result.rows[0]).toEqual(exact);
    expect(immutableScanPath(result.rows[0])).toBe(
      `/extensions/${encodeURIComponent(frozen.id)}/versions/${encodeURIComponent(frozen.version)}/scans/fixture-published-scan`,
    );
    expect(result.rows.slice(1).every((row) => row.scan === null && immutableScanPath(row) === null)).toBe(true);
  });

  it("withholds a mismatched scan digest and ambiguous duplicate rows", () => {
    for (const rows of [
      [{ ...exact, scan: { ...exact.scan!, artifact_sha256: "f".repeat(64) } }],
      [exact, { ...exact, scan: { ...exact.scan!, id: "another-scan" } }],
      [{ ...exact, scan: { ...exact.scan!, id: "" } }],
    ]) {
      const result = completeFrozenEvidence(rows);
      expect(result.published).toBe(0);
      expect(result.awaiting).toBe(30);
      expect(immutableScanPath(result.rows[0])).toBeNull();
    }
  });

  it("does not expand the frozen cohort or merge mismatched artifact identities", () => {
    // The mirror is externally decoded JSON; unexpected identities can be
    // present at runtime even though the static row type names frozen IDs.
    const unexpected = { ...exact, id: "unexpected.extension" } as unknown as ReproducibleBenchmarkRow;
    const wrongVersion = { ...exact, version: "999.0.0" } as unknown as ReproducibleBenchmarkRow;
    const wrongHash = { ...exact, sha256: "f".repeat(64) } as unknown as ReproducibleBenchmarkRow;
    const result = completeFrozenEvidence([unexpected, wrongVersion, wrongHash]);
    expect(result.rows).toHaveLength(30);
    expect(result.published).toBe(0);
    expect(result.awaiting).toBe(30);
  });
});
