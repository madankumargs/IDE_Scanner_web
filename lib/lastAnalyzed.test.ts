import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ metadata: vi.fn(), proof: vi.fn(), notice: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/cloudflareRegistry", () => ({ getCloudflareGateHistoryMetadata: mocks.metadata, getCloudflareRegistryGateEvidence: mocks.proof }));
vi.mock("@/lib/admin/reportNotices", () => ({ attachGateReportNotice: mocks.notice }));
import { lookupLastAnalyzed, selectLastAnalyzed } from "./lastAnalyzed";
import type { CloudflareGateReadSession } from "./cloudflareRegistry";
import { projectLegacyExtensionMetadata, parseExtensionMetadata } from "./publicRegistryExtensionMetadata.mjs";

const item = (version: string, scanned_at: string) => ({ scan_id: `scan-${version}`, extension_id: "Publisher.Tool", version,
  scanned_at, decision: "allow", artifact_sha256: "a".repeat(64) });
const charge = vi.fn();
const session = { generation: "g", allowCompatibilityReads: false, budget: { charge } } as unknown as CloudflareGateReadSession;
beforeEach(() => { vi.resetAllMocks(); mocks.notice.mockImplementation(async ({ scan }) => ({ scan: {
  ...scan, report_notice: null, report_notice_availability: "available", assessment_current: true,
} })); mocks.proof.mockImplementation(async (_id, version) => ({ status: "found", generation: "g", item: {
  ...item(version, "2026-01-01"), registry: "vs-marketplace", artifact_identity: { registry: "vs-marketplace", target_platform: "linux-x64" },
  coverage_percent: 100, analysis_coverage: { required_providers_complete: true }, gate_relationship_review: { declared: 0, scanned: 0, required: false },
} })); });

describe("public historical context", () => {
  it("preserves negative integrity through public metadata projection and parsing", () => {
    const row = { ...item("1", "2026-01-01"), artifact_identity: { registry: "vs-marketplace", target_platform: "linux-x64",
      registry_integrity_mismatch: true, signature: { package_integrity: { metadata_mismatch: true } } } };
    const projected = projectLegacyExtensionMetadata(null, { items: [row] }, "publisher.tool");
    const parsed = parseExtensionMetadata(projected, "publisher.tool");
    expect(parsed?.items[0].artifact_identity).toMatchObject({ registry_integrity_mismatch: true,
      signature: { package_integrity: { metadata_mismatch: true } } });
    expect(() => selectLastAnalyzed(parsed!.items, "publisher.tool", "2")).toThrow();
  });
  it("selects the latest scan date, excluding the requested version and resolving ties deterministically", () => {
    expect(selectLastAnalyzed([item("9", "2025-01-01"), item("1", "2026-01-01"), item("2", "2026-01-01"),
      item("requested", "2027-01-01")], "publisher.tool", "requested")?.scan_id).toBe("scan-2");
    expect(selectLastAnalyzed([], "publisher.tool", "2")).toBeNull();
  });
  it("rejects invalid, foreign and duplicate evidence", () => {
    const valid = item("1", "2026-01-01");
    for (const rows of [[{ ...valid, scanned_at: "invalid" }], [{ ...valid, extension_id: "other.tool" }], [valid, valid]]) {
      expect(() => selectLastAnalyzed(rows, "publisher.tool", "2")).toThrow();
    }
  });
  it("keeps a corrected historical notice visible and links only the exact scan", async () => {
    const latest = item("1", "2026-01-01T00:00:00Z");
    mocks.metadata.mockResolvedValue([latest]);
    mocks.notice.mockResolvedValue({ scan: { report_notice_availability: "available", assessment_current: false,
      report_notice: { ...latest, state: "corrected" } } });
    await expect(lookupLastAnalyzed("publisher.tool", "2", session)).resolves.toEqual({
      scan_id: "scan-1", version: "1", decision: null, scanned_at: latest.scanned_at,
      stored_decision: "allow", registry: "vs-marketplace", target_platform: "linux-x64", artifact_sha256: latest.artifact_sha256,
      report: "/extensions/Publisher.Tool/versions/1/scans/scan-1", applies_to_requested_version: false,
      notice_state: "corrected", assessment_current: false,
    });
    expect(mocks.metadata).toHaveBeenCalledWith("publisher.tool", session);
    expect(charge).toHaveBeenCalledWith(1024, 1);
  });
  it("returns no history for an empty public shard and marks mismatched notices unavailable", async () => {
    mocks.metadata.mockResolvedValueOnce([]).mockResolvedValueOnce([item("1", "2026-01-01")]);
    await expect(lookupLastAnalyzed("publisher.tool", "2", session)).resolves.toBeNull();
    mocks.notice.mockResolvedValue({ scan: { report_notice_availability: "available", assessment_current: true,
      report_notice: { scan_id: "wrong", state: "resolved" } } });
    await expect(lookupLastAnalyzed("publisher.tool", "2", session)).resolves.toMatchObject({ notice_state: "unavailable", assessment_current: false });
  });
});
