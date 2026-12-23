import { describe, expect, it, vi } from "vitest";
import { getCloudflareScanProduct, reusableCloudflareScanId } from "./cloudflareDeepScan";
import { testDatabase } from "./multiScan/testDatabase";

const runtime = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => runtime }));

const coverage = { status: "complete", executable_file_coverage_percent: 100, required_providers_complete: true };

function published(overrides: Record<string, unknown>) {
  const { db, binding } = testDatabase();
  runtime.env = { ABSCISSA_SCAN_DATA: binding };
  const hash = "a".repeat(64);
  const build = "b".repeat(40);
  const bundle = {
    metadata: { profile: "deep", scanner_build: build, ruleset_version: "1", policy_version: "1", score_schema_version: "1" },
    extensions: [{
      extension_id: "example.ext", version: "1.0", artifact_identity: { registry: "openvsx", sha256: hash },
      analysis_status: "complete", analysis_coverage: coverage, decision: "allow", verdict: "benign", public_outcome: "clear",
      ...overrides,
    }],
  };
  db.exec(`INSERT INTO app_scan_jobs(id,extension_id,version,status,scan_purpose,created_at,updated_at)
    VALUES('job','example.ext','1.0','complete','public_intelligence','t','t')`);
  db.prepare(`INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at)
    VALUES('report','job','example.ext','1.0',?,?,'t')`).run(hash, JSON.stringify(bundle));
  db.prepare(`INSERT INTO app_scan_publication_releases
    (id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,
     active,created_at,accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256)
    VALUES('release','1','1','1',?,1,1,1,'t','corpus','1',?)`).run(build, hash);
  db.prepare(`INSERT INTO app_scan_publication_release_reports(release_id,scan_id,extension_id,version,artifact_sha256)
    VALUES('release','report','example.ext','1.0',?)`).run(hash);
  return {
    read: () => getCloudflareScanProduct("example.ext", "1.0", "report", true),
    reuse: () => reusableCloudflareScanId(binding, "example.ext", "1.0", "openvsx"),
  };
}

describe("stored analysis evidence", () => {
  it.each([
    { reason: "absent analysis status", data: { analysis_status: undefined } },
    { reason: "empty analysis status", data: { analysis_status: "" } },
    { reason: "array that stringifies to complete", data: { analysis_status: ["complete"] } },
    { reason: "unknown analysis status", data: { analysis_status: "unknown" } },
    { reason: "explicitly incomplete analysis", data: { analysis_status: "incomplete" } },
    { reason: "missing coverage", data: { analysis_coverage: undefined } },
    { reason: "conflicting coverage", data: { analysis_coverage: { ...coverage, status: "incomplete" } } },
    { reason: "malformed coverage", data: { analysis_coverage: { ...coverage, status: ["complete"] } } },
    { reason: "partial file coverage", data: { analysis_coverage: { ...coverage, executable_file_coverage_percent: 80 } } },
    { reason: "malformed percentage", data: { analysis_coverage: { ...coverage, executable_file_coverage_percent: ["100"] } } },
    { reason: "unfinished analyzers", data: { analysis_coverage: { ...coverage, required_providers_complete: false } } },
  ])("withholds approval and reuse on $reason", async ({ data }) => {
    const report = published(data);
    await expect(report.reuse()).resolves.toBeNull();
    await expect(report.read()).resolves.toMatchObject({
      version: { scan_state: "incomplete" },
      scan: { analysis_status: "incomplete", decision: "incomplete", verdict: "review", public_outcome: "incomplete" },
    });
  });

  it("preserves enforceable blocking evidence when analysis fails", async () => {
    const report = published({ analysis_status: "failed", decision: "block", verdict: "malicious", public_outcome: "confirmed_threat" });
    await expect(report.read()).resolves.toMatchObject({
      version: { scan_state: "failed" },
      scan: { analysis_status: "failed", decision: "block", verdict: "malicious", public_outcome: "confirmed_threat" },
    });
    await expect(report.reuse()).resolves.toBeNull();
  });

  it("never keeps a clean label alongside a block after a failed analysis", async () => {
    const report = published({ analysis_status: "failed", decision: "block" });
    await expect(report.read()).resolves.toMatchObject({
      scan: { analysis_status: "failed", decision: "block", verdict: "review", public_outcome: "incomplete" },
    });
  });

  it("retains complete evidence for both reports and reuse", async () => {
    const report = published({});
    await expect(report.read()).resolves.toMatchObject({
      version: { scan_state: "complete" },
      scan: { analysis_status: "complete", decision: "allow", verdict: "benign", public_outcome: "clear" },
    });
    await expect(report.reuse()).resolves.toBe("report");
  });
});
