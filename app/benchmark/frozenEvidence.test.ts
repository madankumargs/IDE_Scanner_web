import { describe, expect, it } from "vitest";
import { completeFrozenEvidence } from "./frozenEvidence";
import { benchmarkRows } from "@/lib/websiteBenchmarkRows";
import { immutableScanPath, type ReproducibleBenchmarkRow } from "@/lib/benchmarkEvidence";

const frozen = benchmarkRows[0];
const exact: ReproducibleBenchmarkRow = {
  ...frozen,
  scan: {
    id: "fixture-published-scan",
    public_outcome: "clear",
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

  it("rejects digest-only, incomplete or malformed serialized scans", () => {
    const scan = exact.scan!;
    const malformed = [
      { id: scan.id, artifact_sha256: frozen.sha256 },
      { ...scan, analysis_status: "failed" },
      { ...scan, analysis_coverage_status: "partial" },
      { ...scan, required_providers_complete: false },
      { ...scan, required_providers_complete: "true" },
      { ...scan, coverage_percent: "100" },
      { ...scan, coverage_percent: 99 },
      { ...scan, executable_file_coverage_percent: 99 },
      { ...scan, scanner_build: " " },
      { ...scan, ruleset_version: "unknown" },
      { ...scan, policy_version: "legacy" },
      { ...scan, score_schema_version: "undefined" },
      { ...scan, scanned_at: "not-a-date" },
      { ...scan, malware_score: -1 },
      { ...scan, risk_score: 101 },
      { ...scan, risk_score: "10" },
      { ...scan, risk_score: NaN },
      { ...scan, severity: "unknown" },
      { ...scan, decision: "safe" },
      { ...scan, public_outcome: "not-a-public-outcome" },
      { ...scan, public_outcome: "confirmed_threat" },
      { ...scan, public_outcome: "__proto__" },
    ];
    for (const candidate of malformed) {
      const result = completeFrozenEvidence([
        { ...exact, scan: candidate } as unknown as ReproducibleBenchmarkRow,
      ]);
      expect(result.published).toBe(0);
      expect(result.awaiting).toBe(30);
      expect(result.rows[0].scan).toBeNull();
      expect(immutableScanPath(result.rows[0])).toBeNull();
    }
  });

  it.each([
    ["allow", "clear"],
    ["allow", "expected_capability"],
    ["review", "explained_preventive_chain"],
    ["review", "investigate"],
    ["block", "preventive_block"],
    ["block", "confirmed_threat"],
    ["incomplete", "incomplete"],
  ])("preserves the canonical %s / %s outcome on a complete exact scan", (decision, outcome) => {
    const scan = { ...exact.scan!, decision, public_outcome: outcome };
    const result = completeFrozenEvidence([{ ...exact, scan }]);
    expect(result.published).toBe(1);
    expect(result.rows[0].scan).toEqual(scan);
    expect(immutableScanPath(result.rows[0])).not.toBeNull();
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
