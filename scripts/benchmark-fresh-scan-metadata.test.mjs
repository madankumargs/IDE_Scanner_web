import { describe, expect, it } from "vitest";
import { benchmarkFreshScanMetadata } from "./benchmark-fresh-scan-metadata.mjs";

describe("fresh metadata capacity rehearsal", () => {
  it("measures actual SQLite pages and keeps full report payloads out of the hot metadata schema", () => {
    const result = benchmarkFreshScanMetadata(1000);
    expect(result.counts).toMatchObject({
      app_scan_jobs: 1000, app_scan_reports: 1000, app_scan_report_previews: 4000,
      app_scan_job_events: 4000, app_scan_publication_release_reports: 1000, app_scan_report_chunks: 0,
    });
    expect(result.fresh_metadata_bytes).toBe(result.page_size * result.page_count);
    expect(result.fresh_metadata_bytes).toBeLessThan(15 * 1024 * 1024);
    expect(result.canonical_lookup_plan.join(" ")).toContain("app_scan_jobs_public_identity_ci_idx");
    expect(result.publication_cursor_plan.join(" ")).toContain("app_scan_reports_fresh_page_idx");
  });
});
