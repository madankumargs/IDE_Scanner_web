import type { ReproducibleBenchmarkRow } from "@/lib/benchmarkEvidence";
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
      scan: typeof scan?.artifact_sha256 === "string"
        && scan.artifact_sha256.toLowerCase() === frozen.sha256.toLowerCase()
        && typeof scan.id === "string" && !!scan.id.trim() ? scan : null,
    };
  });
  const published = complete.filter((row) => row.scan !== null).length;
  return { rows: complete, published, awaiting: complete.length - published };
}
