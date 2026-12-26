import { benchmarkScanIsComplete, type ReproducibleBenchmarkRow } from "@/lib/benchmarkEvidence";
import { PUBLIC_OUTCOMES } from "@/lib/publicOutcome";
import type { PublicOutcome } from "@/lib/types";
import { benchmarkRows } from "@/lib/websiteBenchmarkRows";

/** The published mirror may omit the benchmark corpus when no results are ready.
 * Restore only public, immutable corpus identities; never invent a scan.
 */
export function completeFrozenEvidence(rows: readonly ReproducibleBenchmarkRow[]) {
  const complete = benchmarkRows.map((frozen): ReproducibleBenchmarkRow => {
    const matches = rows.filter((row) =>
      typeof row?.id === "string" && row.id.toLowerCase() === frozen.id.toLowerCase()
      && row.version === frozen.version
      && typeof row.sha256 === "string" && row.sha256.toLowerCase() === frozen.sha256.toLowerCase(),
    );
    const scan = matches.length === 1 ? matches[0].scan : null;
    return {
      ...frozen,
      scan: completeCanonicalScan(scan, frozen.sha256) ? scan : null,
    };
  });
  const published = complete.filter((row) => row.scan !== null).length;
  return { rows: complete, published, awaiting: complete.length - published };
}

type BenchmarkScan = NonNullable<ReproducibleBenchmarkRow["scan"]>;

function provenance(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== ""
    && !["legacy", "unknown", "undefined", "null"].includes(value.trim().toLowerCase());
}

function index(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

/** Apply the existing benchmark completeness predicate to the flattened mirror
 * coverage fields, plus validate the serialized fields rendered by this page.
 * No validity or publication attestation is synthesized here.
 */
function completeCanonicalScan(scan: unknown, digest: string): scan is BenchmarkScan {
  if (!scan || typeof scan !== "object" || Array.isArray(scan)) return false;
  const candidate = scan as Record<string, unknown>;
  if (!provenance(candidate.id) || candidate.id === "." || candidate.id === ".."
    || typeof candidate.artifact_sha256 !== "string"
    || candidate.artifact_sha256.toLowerCase() !== digest.toLowerCase()
    || !provenance(candidate.scanner_build) || !provenance(candidate.ruleset_version)
    || !provenance(candidate.policy_version) || !provenance(candidate.score_schema_version)
    || candidate.coverage_percent !== 100 || candidate.executable_file_coverage_percent !== 100
    || !benchmarkScanIsComplete(candidate, {
      status: candidate.analysis_coverage_status,
      required_providers_complete: candidate.required_providers_complete,
      executable_file_coverage_percent: candidate.executable_file_coverage_percent,
    })
    || typeof candidate.public_outcome !== "string"
    || !Object.hasOwn(PUBLIC_OUTCOMES, candidate.public_outcome)
    || PUBLIC_OUTCOMES[candidate.public_outcome as PublicOutcome].tone !== candidate.decision
    || typeof candidate.decision_reason !== "string"
    || typeof candidate.severity !== "string"
    || !["INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(candidate.severity)
    || !index(candidate.risk_score) || !index(candidate.malware_score)
    || typeof candidate.scanned_at !== "string" || !Number.isFinite(Date.parse(candidate.scanned_at))
  ) return false;
  return true;
}
