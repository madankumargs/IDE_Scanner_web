import { describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  db: { from: vi.fn() },
  publicDb: vi.fn(),
  snapshot: vi.fn(),
  product: vi.fn(),
  catalog: vi.fn(),
  calls: [] as Array<{ table: string; method: string; args: unknown[] }>,
}));

vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("@/lib/supabase", () => ({ publicDb: harness.publicDb }));
vi.mock("@/lib/publicRegistrySnapshot", () => ({
  getPublicRegistrySnapshot: harness.snapshot,
  getPublicRegistryProduct: harness.product,
}));
vi.mock("@/lib/marketplace", () => ({
  isConcreteVersion: () => true,
  listMarketplaceVersions: vi.fn(async () => []),
  resolveMarketplaceExtension: vi.fn(async () => null),
  searchMarketplace: vi.fn(async () => []),
}));
vi.mock("@/lib/cloudflareRegistry", () => ({
  getCloudflareRegistryCatalogExtension: harness.catalog,
  getCloudflareRegistryExtensionMetadata: vi.fn(async () => ({ source: "legacy", metadata: null })),
  getCloudflareRegistryProduct: vi.fn(async () => null),
  getCloudflareRegistrySection: vi.fn(async () => null),
}));
vi.mock("@/lib/cloudflareDeepScan", () => ({
  cloudflarePrivateAvailable: () => false,
  getCloudflareScanProduct: vi.fn(async () => null),
  getCloudflareScanSummary: vi.fn(async () => null),
}));
vi.mock("@/lib/publicationHealth", () => ({
  hasAccuracyGateAttestation: (value: Record<string, unknown> | null | undefined) => Boolean(
    value?.accuracy_gate_corpus_id
    && value?.accuracy_gate_corpus_version
    && /^[0-9a-f]{64}$/i.test(String(value?.accuracy_gate_sha256 || "")),
  ),
}));

import { getPublishedVersionScanProduct, getPublicVersionSummary, getBadgeDecision, getPublicAnalysisHistory, getVersionScanProduct } from "./productData";

const build = "a".repeat(40);
const attestedRelease = {
  id: "release-1",
  policy_version: "policy-1",
  ruleset_version: "rules-1",
  score_schema_version: "schema-1",
  scanner_build: build,
  accuracy_gate_corpus_id: "holdout-1",
  accuracy_gate_corpus_version: "2026-09-19",
  accuracy_gate_sha256: "b".repeat(64),
};

function query(table: string, result: unknown) {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "is", "order", "limit", "ilike"]) {
    builder[method] = (...args: unknown[]) => {
      harness.calls.push({ table, method, args });
      return builder;
    };
  }
  builder.maybeSingle = () => builder;
  builder.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
  return builder;
}

function configureDatabase(release: unknown, members: unknown[] = [], scans: unknown[] = [], extensions: unknown[] = []) {
  harness.calls = [];
  harness.db.from.mockImplementation((table: string) => query(table, {
    "scan_publication_releases": { data: release, error: null },
    "scan_publication_release_scans": { data: members, error: null },
    scans: { data: scans, error: null },
    extensions: { data: extensions, error: null },
  }[table] || { data: [], error: null }));
  harness.publicDb.mockReturnValue(harness.db);
}

const mirroredHistory = {
  scan_id: "mirror-1",
  extension_id: "mirror.extension",
  version: "1.0.0",
  display_name: "Mirror Extension",
  severity: "INFO",
  decision: "allow",
  public_outcome: "clear",
  decision_basis: "published_release",
  evidence_confidence: "high",
  scanned_at: "2026-09-19T00:00:00Z",
  coverage_percent: 100,
  decision_reason: "Published exact artifact.",
  publisher: "mirror",
  publisher_verified: true,
  description: "",
  icon_url: "",
  risk_score: 0,
  malware_score: 0,
  artifact_sha256: "c".repeat(64),
  provenance_tier: "publisher",
  expected_profile_id: "default",
  capability_assessment: {},
  scanner_build: build,
  ruleset_version: "rules-1",
  score_schema_version: "schema-1",
};

describe("public publication boundaries", () => {
  it("returns an older exact attested snapshot report and never promotes a different or private ID", async () => {
    harness.product.mockReset().mockResolvedValue({
      extension: { id: "publisher.extension" }, versions: [{ version: "2" }, { version: "1" }],
      scans: [{ version: "1", scan: { id: "previously-published", extension_id: "publisher.extension", version: "1",
        artifact_sha256: "a".repeat(64), analysis_status: "complete" }, findings: [{ rule_id: "published-finding" }], files: [], dependencies: [] }],
    });
    harness.snapshot.mockReset().mockResolvedValue(null);
    configureDatabase(null);
    expect(await getPublishedVersionScanProduct("publisher.extension", "1", "previously-published")).toMatchObject({
      scan: { id: "previously-published" }, findings: [{ rule_id: "published-finding" }],
    });
    expect(await getPublishedVersionScanProduct("publisher.extension", "1", "private")).toBeNull();
    expect(await getPublishedVersionScanProduct("publisher.extension", "2", "previously-published")).toBeNull();
    expect(harness.calls.some(call => call.table === "scan_job_results")).toBe(false);
    expect(harness.calls.some(call => call.table === "scans")).toBe(false);
    harness.product.mockReset().mockResolvedValue(null);
    harness.catalog.mockReset().mockResolvedValue(null);
    harness.snapshot.mockReset().mockResolvedValue(null);
    harness.publicDb.mockReset();
    harness.calls = [];
  });

  it("projects only published summary fields without touching the evidence mirror or owner tables", async () => {
    harness.catalog.mockResolvedValueOnce({ id: "p.ext", latest_version: "1", registry: "vs-marketplace" });
    configureDatabase(attestedRelease, [{ scan_id: "published" }], [
      { id: "published", extension_id: "p.ext", version: "1", decision: "allow", canonical_report: "secret", required_providers_complete: true, analysis_coverage: { analyzed_executable_files: ["private-path"] } },
    ]);
    const summary = await getPublicVersionSummary("p.ext", "1");
    expect(summary?.scan).toMatchObject({ id: "published", decision: "allow" });
    expect(summary?.scan).not.toHaveProperty("analysis_coverage");
    expect(JSON.stringify(summary)).not.toContain("private-path");
    expect(JSON.stringify(summary)).not.toContain("secret");
    expect(harness.product).not.toHaveBeenCalled();
    expect(harness.snapshot).not.toHaveBeenCalled();
    expect(harness.calls.some(c => c.table === "scan_job_results")).toBe(false);
    expect(harness.calls.find(c => c.table === "scans" && c.method === "select")?.args[0]).not.toMatch(/\*|canonical_report|artifact_inventory/);
  });
  it("keeps compact attested contradiction evidence without disclosing raw paths", async () => {
    harness.catalog.mockReset().mockResolvedValueOnce({ id: "p.ext", latest_version: "1", registry: "vs-marketplace" });
    harness.publicDb.mockReturnValue(null);
    harness.snapshot.mockResolvedValueOnce({ inventory: { publication: attestedRelease, items: [{
      ...mirroredHistory, extension_id: "p.ext", version: "1", required_providers_complete: true,
      analysis_coverage: { required_providers_complete: false, executable_file_coverage_percent: -1, discovered_files: 0, analyzed_executable_files: ["private-path"] },
    }] } });
    const summary = await getPublicVersionSummary("p.ext", "1");
    expect(summary?.scan).toMatchObject({ analysis_coverage: { required_providers_complete: false, executable_file_coverage_percent: -1, discovered_files: 0 } });
    expect(JSON.stringify(summary)).not.toContain("private-path");
    harness.snapshot.mockReset().mockResolvedValue(null);
  });

  it("does not expose live history when the active release is unattested", async () => {
    harness.snapshot.mockReset().mockResolvedValue({ history: [mirroredHistory] });
    configureDatabase(null, [], [{ id: "unpublished-1" }]);

    const result = await getPublicAnalysisHistory();

    expect(result.items[0]?.scan_id).toBe("mirror-1");
    expect(result.items).toHaveLength(1);
    expect(harness.calls.some((call) => call.table === "scans")).toBe(false);
  });

  it("constrains live history to the attested release identity and members", async () => {
    harness.snapshot.mockReset().mockResolvedValue(null);
    configureDatabase(
      { ...attestedRelease },
      [{ scan_id: "public-1" }],
      [{
        id: "public-1",
        extension_id: "publisher.extension",
        version: "1.0.0",
        artifact_sha256: "c".repeat(64),
        severity: "INFO",
        decision: "allow",
        public_outcome: "clear",
        decision_basis: "published_release",
        evidence_confidence: "high",
        provenance_tier: "publisher",
        expected_profile_id: "default",
        capability_assessment: {},
        score_schema_version: "schema-1",
        risk_score: 0,
        malware_score: 0,
        coverage_percent: 100,
        scanner_build: build,
        ruleset_version: "rules-1",
        scanned_at: "2026-09-19T00:00:00Z",
      }],
      [{ id: "publisher.extension", display_name: "Published Extension", publisher: "publisher", description: "", icon_url: "", publisher_verified: true }],
    );

    const result = await getPublicAnalysisHistory();
    const scanCalls = harness.calls.filter((call) => call.table === "scans");

    expect(result.items[0]?.scan_id).toBe("public-1");
    expect(scanCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ method: "eq", args: ["policy_version", "policy-1"] }),
      expect.objectContaining({ method: "eq", args: ["ruleset_version", "rules-1"] }),
      expect.objectContaining({ method: "eq", args: ["score_schema_version", "schema-1"] }),
      expect.objectContaining({ method: "eq", args: ["scanner_build", build] }),
      expect.objectContaining({ method: "in", args: ["id", ["public-1"]] }),
    ]));
  });

  it("does not expose a raw database badge when no attested release exists", async () => {
    harness.snapshot.mockReset().mockResolvedValue(null);
    harness.product.mockReset().mockResolvedValue(null);
    configureDatabase(null);
    harness.db.from.mockImplementation((table: string) => query(table, table === "extensions"
      ? { data: { id: "publisher.extension" }, error: null }
      : table === "scan_publication_releases"
        ? { data: null, error: null }
        : { data: [], error: null }));

    const result = await getBadgeDecision("publisher.extension");

    expect(result.found).toBe(false);
    expect(result.decision).toBeNull();
  });

  it("does not load an arbitrary immutable scan ID from the database", async () => {
    harness.snapshot.mockReset().mockResolvedValue(null);
    harness.product.mockReset().mockResolvedValue(null);
    harness.calls = [];
    harness.db.from.mockImplementation((table: string) => query(table, {
      extensions: { data: { id: "publisher.extension" }, error: null },
      extension_versions: { data: { extension_id: "publisher.extension", version: "1.0.0" }, error: null },
      scan_publication_releases: { data: null, error: null },
      scan_job_results: { data: [], error: null },
    }[table] || { data: [], error: null }));
    harness.publicDb.mockReturnValue(harness.db);

    await expect(getVersionScanProduct("publisher.extension", "1.0.0", "unpublished-scan")).resolves.toBeNull();
    expect(harness.calls.some((call) => call.table === "scans")).toBe(false);
  });

  it("resolves an older owned scan when a catalog entry and newer snapshot exist", async () => {
    harness.product.mockReset().mockResolvedValue({ detail_state: "full", scans: [{ version: "1.0.0", scan: { id: "newer" } }], versions: [] });
    harness.catalog.mockReset().mockResolvedValue({ id: "publisher.extension" });
    harness.calls = [];
    let canReadOlder = true;
    harness.db.from.mockImplementation((table: string) => {
      if (table === "scan_job_results") {
        let requestedId: string | null = null;
        const builder = query(table, { data: [{ scan_id: "older" }], error: null });
        builder.eq = (field: string, value: string) => { if (field === "scan_id") requestedId = value; return builder; };
        builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: requestedId ? (canReadOlder ? [{ scan_id: "older" }] : []) : [{ scan: { id: "newer", version: "1.0.0" } }], error: null }).then(resolve);
        return builder;
      }
      return query(table, {
        extensions: { data: { id: "publisher.extension" }, error: null },
        extension_versions: { data: { extension_id: "publisher.extension", version: "1.0.0" }, error: null },
        scan_publication_releases: { data: null, error: null },
        scans: { data: { id: "older", extension_id: "publisher.extension", version: "1.0.0" }, error: null },
      }[table] || { data: [], error: null });
    });
    const result = await getVersionScanProduct("publisher.extension", "1.0.0", "older", harness.db as never, { includePreviews: false });
    expect(result?.scan).toMatchObject({ id: "older" });
    expect(harness.calls.some((call) => call.table === "scans" && call.method === "eq" && call.args[0] === "id" && call.args[1] === "older")).toBe(true);
    canReadOlder = false;
    harness.calls = [];
    expect(await getVersionScanProduct("publisher.extension", "1.0.0", "older", harness.db as never, { includePreviews: false })).toBeNull();
    expect(harness.calls.some((call) => call.table === "scans" && call.method === "eq" && call.args[0] === "id" && call.args[1] === "older")).toBe(false);
  });

  it("serves an attested registry snapshot when the private report is not on the active join", async () => {
    harness.snapshot.mockReset().mockResolvedValue(null);
    harness.product.mockReset().mockResolvedValue({
      detail_state: "summary_only",
      extension: { id: "publisher.extension" },
      versions: [{ extension_id: "publisher.extension", version: "1.0.0" }],
      scans: [{
        version: "1.0.0",
        scan: {
          id: "published-scan",
          extension_id: "publisher.extension",
          version: "1.0.0",
          artifact_sha256: "a".repeat(64),
          analysis_status: "complete",
          decision: "allow",
        },
        findings: [],
        files: [],
        dependencies: [],
      }],
    });
    configureDatabase(null);

    const result = await getVersionScanProduct("publisher.extension", "1.0.0", "published-scan");

    expect(result?.scan).toMatchObject({
      id: "published-scan",
      extension_id: "publisher.extension",
      version: "1.0.0",
    });
    expect(result?.findings).toEqual([]);
  });
});
