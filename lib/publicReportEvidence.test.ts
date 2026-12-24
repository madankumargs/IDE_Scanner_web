import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildRegistryAssets } from "@/scripts/build-registry-assets.mjs";
import { compactPublicCoverage } from "./publicReportEvidence.mjs";
import { reportVerdict } from "./reportVerdict";
import type { CatalogExtension } from "./productData";
import PublicSecuritySummary from "@/app/PublicSecuritySummary";

const fixture = vi.hoisted(() => ({ privateDb: vi.fn(), assets: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/cloudflarePrivate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cloudflarePrivate")>()),
  privateDb: fixture.privateDb,
}));
vi.mock("./registryAssets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./registryAssets")>()),
  registryAssets: fixture.assets,
}));
import { getCloudflareScanSummary } from "./cloudflareDeepScan";

const id = "fixture.evidence";
const version = "1.0.0";
const digest = "a".repeat(64);
const scannerBuild = "b".repeat(40);
const created_at = "2026-12-01T00:00:00.000Z";
const extension = { id, display_name: "Evidence Fixture", publisher: "fixture", registry: "vs-marketplace" } as CatalogExtension;
const member = { id: "fixture-scan", extension_id: id, version, artifact_sha256: digest, created_at };
const publication = {
  release_id: "fixture-release", policy_version: "fixture-policy", ruleset_version: "fixture-rules",
  score_schema_version: "2", scanner_build: scannerBuild,
  accuracy_gate_corpus_id: "fixture-corpus", accuracy_gate_corpus_version: "1", accuracy_gate_sha256: digest,
};
function scan(decision = "allow", coverage: Record<string, unknown> = {}) {
  return {
    ...member, scanner_build: scannerBuild, ruleset_version: publication.ruleset_version,
    analysis_status: "complete", decision, public_outcome: decision === "allow" ? "clear" : "investigate", coverage_percent: 100,
    artifact_identity: { extension_id: id, version, sha256: digest, registry: extension.registry },
    artifact_inventory: { file_count: 1, files: [{ path: "private-test-file.js" }] },
    analysis_coverage: {
      status: "complete", required_providers_complete: true,
      executable_file_coverage_percent: 100, coverage_percent: 100,
      required_providers: ["ast"], completed_required_providers: ["ast"],
      analyzed_executable_files: ["private-test-file.js"], ...coverage,
    },
    provider_coverage: { ast: { status: "completed", file: "private-test-file.js" } },
  };
}
type Scan = ReturnType<typeof scan>;
let output: string;
beforeEach(() => {
  output = mkdtempSync(join(tmpdir(), "guardrails-summary-fixture-"));
  fixture.privateDb.mockReset();
  fixture.assets.mockReset();
});
afterEach(() => rmSync(output, { recursive: true, force: true }));

function buildAsset(s: Scan) {
  buildRegistryAssets({
    schema_version: 1, inventory: { publication, items: [{ ...s, scan_id: s.id }] },
    products: { [id]: { extension, versions: [{ version }], scans: [{ version, scan: s, findings: [], files: [], dependencies: [] }] } },
  }, output);
  return JSON.parse(readFileSync(join(output, "summary", id + ".json"), "utf8"));
}
function mockPublication(s: Scan, withAsset: boolean) {
  // Stub only fixture queries; no external connection or production mutation.
  const raw = JSON.stringify({ extensions: [s], metadata: { created_at, scanner_build: scannerBuild } });
  fixture.privateDb.mockReturnValue({
    prepare(sql: string) {
      return { bind: (...args: string[]) => ({
        first: async () => {
          if (sql.includes("SELECT id FROM app_scan_publication_releases")) return { id: publication.release_id };
          if (sql.includes("SELECT report.report_json") && args.join("|") === [s.id, id, version].join("|")) {
            return { report_json: raw, artifact_sha256: digest, created_at };
          }
          throw new Error("Unexpected fixture first query");
        },
        all: async () => {
          if (sql.includes("SELECT report.scan_id AS id") && args.join("|") === [publication.release_id, id].join("|")) return { results: [member] };
          throw new Error("Unexpected fixture all query");
        },
      }), first: async () => {
        if (sql.includes("SELECT id FROM app_scan_publication_releases")) return { id: publication.release_id };
        throw new Error("Unexpected fixture unbound query");
      } };
    },
  });
  const envelope = withAsset ? buildAsset(s) : null;
  fixture.assets.mockReturnValue(envelope ? {
    fetch: async (request: Request) => {
      if (!request.url.endsWith("/summary/" + id + ".json")) throw new Error("Unexpected fixture asset path");
      return Response.json(envelope);
    },
  } : null);
  return envelope;
}

it.each(["allow", "review"])("keeps the actual asset shard's complete %s verdict through the D1 summary and rendered public page", async decision => {
  const envelope = mockPublication(scan(decision), true);
  expect(envelope.product.scans[0].scan.analysis_coverage.required_providers_complete).toBe(true);
  expect(JSON.stringify(envelope.product)).not.toContain("private-test-file.js");
  const summary = await getCloudflareScanSummary(id, version);
  expect(reportVerdict(summary!, id, version, extension.registry)).toMatchObject({ decision, complete: true, analyzerStatus: "Completed" });
  const html = renderToStaticMarkup(createElement(PublicSecuritySummary, {
    extension, version, versions: [], scan: summary, signedIn: false,
  }));
  expect(html).toContain("<strong>" + decision[0].toUpperCase() + decision.slice(1) + "</strong>");
  expect(html).toContain("Coverage · 100% · Required analyzers · Completed");
});

it("preserves actual stored report analyzer evidence on the asset-miss D1 fallback", async () => {
  mockPublication(scan("allow"), false);
  const summary = await getCloudflareScanSummary(id, version);
  expect(summary?.analysis_coverage).toMatchObject({ required_providers_complete: true });
  expect(JSON.stringify(summary)).not.toContain("private-test-file.js");
  expect(reportVerdict(summary!, id, version, extension.registry).decision).toBe("allow");
});

it.each([
  { required_providers_complete: undefined, required_providers: [], completed_required_providers: [] },
  { completed_required_providers: [] },
  { providers: { ast: { status: "failed" } } },
  { analyzed_executable_files: [] },
  { executable_file_coverage_percent: "100" },
  { coverage_percent: 99 },
])("never promotes missing or contradictory evidence during compaction (%j)", coverage => {
  const s = scan("allow", coverage);
  const projected = { ...s, provider_coverage: undefined, artifact_inventory: undefined, analysis_coverage: compactPublicCoverage(s) };
  expect(reportVerdict(projected, id, version, extension.registry).decision).toBe("incomplete");
});

it("does not downgrade an explicitly nonempty, data-only theme with zero executable candidates", () => {
  const s = scan("allow", {
    executable_candidates: [], analyzed_executable_files: [], discovered_files: 8,
    declared_entrypoints: [], missing_entrypoints: [],
  });
  expect(reportVerdict(s, id, version, extension.registry, 8)).toMatchObject({ decision: "allow", complete: true });
  const compact = buildAsset(s).product.scans[0].scan;
  expect(reportVerdict(compact, id, version, extension.registry)).toMatchObject({ decision: "allow", complete: true });
  for (const contradict of [
    { executable_candidates: undefined }, { executable_candidates: ["index.js"] },
    { discovered_files: 0 }, { declared_entrypoints: ["index.js"] }, { missing_entrypoints: ["index.js"] },
  ]) {
    const invalid = { ...s, analysis_coverage: { ...s.analysis_coverage, ...contradict } };
    expect(reportVerdict(invalid, id, version, extension.registry).decision).toBe("incomplete");
    const compactInvalid = { ...invalid, analysis_coverage: compactPublicCoverage(invalid) };
    expect(reportVerdict(compactInvalid, id, version, extension.registry).decision).toBe("incomplete");
  }
});

it("does not invent a clear outcome when the stored report lacks it", async () => {
  const s = scan("allow");
  mockPublication({ ...s, public_outcome: "" }, false);
  const summary = await getCloudflareScanSummary(id, version);
  expect(reportVerdict(summary!, id, version, extension.registry).decision).toBe("review");
});

it.each([
  { sha256: "c".repeat(64) }, { extension_id: "other.extension" }, { version: "2.0.0" },
  { original_registry_artifact: false }, { verified: false },
  { signature: { package_integrity: { matched: false, raw: "private-test-signature" } } },
  { signature: { metadata_matches_artifact: false, raw: "private-test-signature" } },
])("preserves negative exact identity evidence on the actual D1 fallback (%j)", identity => {
  // The direct source is intentionally contradictory for this fixture. Do not
  // let the reader's compact identity allow it merely by dropping the flags.
  const s = scan("allow");
  const contradictory = { ...s, artifact_identity: { ...s.artifact_identity, ...identity } };
  mockPublication(contradictory, false);
  return getCloudflareScanSummary(id, version).then(summary => {
    expect(summary).not.toBeNull();
    expect(reportVerdict(summary!, id, version, extension.registry).decision).toBe("incomplete");
    expect(JSON.stringify(summary)).not.toContain("private-test-signature");
  });
});
