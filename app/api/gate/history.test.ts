import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ begin: vi.fn(), current: vi.fn(), proof: vi.fn(), history: vi.fn(), notice: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/cloudflareRegistry", () => ({ beginCloudflareGateRead: mocks.begin, cloudflareGateGenerationStillCurrent: mocks.current,
  getCloudflareRegistryGateEvidence: mocks.proof, getCloudflareGateHistoryMetadata: mocks.history }));
vi.mock("@/lib/admin/reportNotices", () => ({ attachGateReportNotice: mocks.notice }));
import { GET } from "./route";
import { parseExtensionMetadata, projectLegacyExtensionMetadata } from "@/lib/publicRegistryExtensionMetadata.mjs";

const historical = { scan_id: "old-scan", extension_id: "publisher.tool", version: "1", artifact_sha256: "a".repeat(64), decision: "allow",
  registry: "vs-marketplace", artifact_identity: { registry: "vs-marketplace", target_platform: "linux-x64", verified: true },
  scanned_at: "2026-01-01T00:00:00Z", coverage_percent: 100, analysis_coverage: { required_providers_complete: true },
  gate_relationship_review: { declared: 0, scanned: 0, required: false } };
const request = (strict = false) => new Request("https://example.test/api/gate?extension=publisher.tool&version=2" + (strict ? "&fail-on=unreviewed" : ""));
beforeEach(() => {
  vi.resetAllMocks();
  mocks.begin.mockResolvedValue({ generation: "g", allowCompatibilityReads: false, budget: { charge: vi.fn() } });
  mocks.current.mockResolvedValue(true);
  mocks.history.mockResolvedValue([historical]);
  mocks.proof.mockImplementation(async (_id, version) => version === "2" ? { status: "missing", generation: "g" }
    : { status: "found", generation: "g", item: historical });
  mocks.notice.mockImplementation(async ({ scan }) => ({ scan: { ...scan, report_notice: null, report_notice_availability: "available", assessment_current: true } }));
});

describe("historical gate route", () => {
  it.each([
    ["registry integrity", { registry_integrity_mismatch: true }],
    ["package metadata", { signature: { package_integrity: { metadata_mismatch: true } } }],
  ])("fails exact approvals with %s mismatch", async (_name, negative) => {
    const exact = new Request("https://example.test/api/gate?extension=publisher.tool&version=1");
    const baseline = await GET(exact);
    expect(baseline.status).toBe(200);
    expect(await baseline.json()).toMatchObject({ verdict: "pass", decision: "allow" });
    for (const location of ["identity", "scan"]) {
      const item = location === "identity"
        ? { ...historical, artifact_identity: { ...historical.artifact_identity, ...negative } }
        : { ...historical, ...negative };
      mocks.proof.mockResolvedValue({ status: "found", generation: "g", item });
      const response = await GET(exact);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ verdict: "fail", decision: "incomplete" });
    }
  });
  it("preserves missing-version HTTP policy and binds historical identity", async () => {
    for (const strict of [false, true]) {
      const response = await GET(request(strict));
      expect(response.status).toBe(strict ? 422 : 200);
      expect(await response.json()).toMatchObject({ verdict: strict ? "fail" : "unreviewed", decision: null,
        last_analyzed_status: "available", last_analyzed: { scan_id: "old-scan", registry: "vs-marketplace", target_platform: "linux-x64",
          stored_decision: "allow", decision: null, assessment_current: false, applies_to_requested_version: false } });
    }
  });
  it("withholds an affirmative decision for incomplete legacy evidence and corrected reports", async () => {
    mocks.proof.mockImplementation(async (_id, version) => version === "2" ? { status: "missing", generation: "g" }
      : { status: "found", generation: "g", item: { ...historical, coverage_percent: 40 } });
    let body = await (await GET(request())).json();
    expect(body.last_analyzed).toMatchObject({ stored_decision: "allow", decision: null, assessment_current: false });
    mocks.notice.mockImplementation(async ({ scan }) => ({ scan: { ...scan, report_notice_availability: "available", assessment_current: false,
      report_notice: { scan_id: scan.id, extension_id: scan.extension_id, version: scan.version, artifact_sha256: scan.artifact_sha256, state: "corrected" } } }));
    body = await (await GET(request())).json();
    expect(body.last_analyzed).toMatchObject({ notice_state: "corrected", decision: null, assessment_current: false });
  });
  it("rejects missing platform, conflicting provider and changed scan identity", async () => {
    for (const item of [ { ...historical, artifact_identity: { registry: "vs-marketplace" } },
      { ...historical, registry: "openvsx" }, { ...historical, scan_id: "changed" } ]) {
      mocks.proof.mockImplementation(async (_id, version) => version === "2" ? { status: "missing", generation: "g" }
        : { status: "found", generation: "g", item });
      const response = await GET(request());
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ verdict: "unreviewed", last_analyzed: null, last_analyzed_status: "unavailable" });
    }
  });
  it("rejects a changed platform or digest between historical metadata and the exact report proof", async () => {
    for (const identity of [{ registry: "vs-marketplace", target_platform: "win32-x64" },
      { registry: "vs-marketplace", target_platform: "linux-x64", sha256: "b".repeat(64) }]) {
      mocks.history.mockResolvedValue([{ ...historical, artifact_identity: identity }]);
      const response = await GET(request());
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ verdict: "unreviewed", last_analyzed: null, last_analyzed_status: "unavailable" });
    }
  });
  it.each([
    ["verified", { verified: false }],
    ["original registry artifact", { original_registry_artifact: false }],
    ["registry integrity", { registry_integrity_mismatch: true }],
    ["signature metadata", { signature: { metadata_matches_artifact: false } }],
    ["package integrity", { signature: { package_integrity: { matched: false } } }],
    ["package metadata", { signature: { package_integrity: { metadata_mismatch: true } } }],
  ])("rejects explicit %s failures in both selected metadata and exact proof", async (_name, negative) => {
    const bad = { ...historical, artifact_identity: { ...historical.artifact_identity, ...negative } };
    for (const source of ["selected", "proof"]) {
      mocks.history.mockResolvedValue([source === "selected" ? bad : historical]);
      mocks.proof.mockImplementation(async (_id, version) => version === "2" ? { status: "missing", generation: "g" }
        : { status: "found", generation: "g", item: source === "proof" ? bad : historical });
      const response = await GET(request());
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ verdict: "unreviewed", decision: null,
        last_analyzed: null, last_analyzed_status: "unavailable" });
      expect(mocks.notice).not.toHaveBeenCalled();
    }
  });
  it.each([
    { verified: false }, { original_registry_artifact: false }, { registry_integrity_mismatch: true },
    { signature: { metadata_matches_artifact: false } }, { signature: { package_integrity: { matched: false } } },
    { signature: { package_integrity: { metadata_mismatch: true } } },
  ])("retains scan-level negative evidence through public projection: %j", async negative => {
    const row = { ...historical, artifact_identity: { ...historical.artifact_identity }, ...negative };
    const projected = projectLegacyExtensionMetadata(null, { items: [row] }, "publisher.tool");
    const parsed = parseExtensionMetadata(projected, "publisher.tool");
    expect(parsed?.items).toHaveLength(1);
    mocks.history.mockResolvedValue(parsed!.items);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ verdict: "unreviewed", last_analyzed: null, last_analyzed_status: "unavailable" });
    expect(mocks.notice).not.toHaveBeenCalled();
  });
});
