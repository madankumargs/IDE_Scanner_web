import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getVersionScanProduct: vi.fn() }));
vi.mock("@/lib/productData", () => ({
  getVersionScanProduct: mocks.getVersionScanProduct,
}));
vi.mock("@/lib/requestScanEvidence", () => ({ requestScanEvidence: async () => mocks.getVersionScanProduct }));
import { GET } from "./route";

const context = {
  params: Promise.resolve({
    id: "publisher.extension",
    version: "1.2.3",
    scanId: "scan-1",
  }),
};

describe("immutable scan evidence export", () => {
  beforeEach(() => mocks.getVersionScanProduct.mockReset());

  it("exports only the requested terminal scan with immutable caching", async () => {
    mocks.getVersionScanProduct.mockResolvedValue({
      scan: {
        id: "scan-1",
        extension_id: "publisher.extension",
        version: "1.2.3",
        artifact_sha256: "a".repeat(64),
        analysis_status: "incomplete",
        decision: "review",
        internal_note: "never export",
        artifact_inventory: { extension_relationship_inventory: { entries: [{ extension_id: "partner.child", relationship: "extension_dependency" }], resolution: [] } },
      },
      findings: [{ rule_id: "network", evidence: { raw: "never export" } }],
      files: [{ path: "extension.js", content: "never export source" }],
      dependencies: [{ name: "dep", version: "1.0.0", advisories: [{ raw: "never export" }] }],
    });
    const response = await GET(new Request("https://example.test"), context);
    expect(response.status).toBe(200);
    expect(mocks.getVersionScanProduct).toHaveBeenCalledWith(
      "publisher.extension",
      "1.2.3",
      "scan-1",
    );
    expect(response.headers.get("cache-control")).toBe(
      "private, no-store",
    );
    expect(response.headers.get("content-disposition")).toContain(
      "scan-1-evidence.json",
    );
    const payload = await response.json();
    expect(payload).toMatchObject({
      immutable_report: true,
      identity: { id: "scan-1" },
      relationship_evidence: { requires_separate_review: true },
    });
    expect(JSON.stringify(payload)).not.toContain("internal_note");
    expect(JSON.stringify(payload)).not.toContain("never export source");
    expect(JSON.stringify(payload)).not.toContain('"evidence"');
    expect(JSON.stringify(payload)).not.toContain('"advisories"');
  });

  it("keeps a separately scanned blocked child under review when the parent is allowed", async () => {
    mocks.getVersionScanProduct.mockResolvedValue({
      scan: {
        id: "scan-1",
        extension_id: "publisher.extension",
        version: "1.2.3",
        analysis_status: "complete",
        decision: "allow",
        artifact_inventory: {
          extension_relationship_inventory: {
            entries: [{ extension_id: "partner.child", relationship: "extension_dependency" }],
            resolution: [{
              extension_id: "partner.child",
              relationship: "extension_dependency",
              status: "scanned",
              resolved_extension_id: "partner.child",
              resolved_version: "2.0.0",
              resolved_artifact_sha256: "b".repeat(64),
              decision: "block",
            }],
          },
        },
      },
    });
    const response = await GET(new Request("https://example.test"), context);
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toMatchObject({
      outcome: { decision: "allow" },
      relationship_evidence: {
        resolution: [{
          resolved_extension_id: "partner.child",
          resolved_version: "2.0.0",
          resolved_artifact_sha256: "b".repeat(64),
          status: "scanned",
        }],
        requires_separate_review: true,
      },
    });
    expect(payload.relationship_evidence.resolution[0]).not.toHaveProperty("decision");
  });

  it("rejects non-terminal evidence", async () => {
    mocks.getVersionScanProduct.mockResolvedValue({
      scan: { id: "scan-1", analysis_status: "running" },
    });
    expect(
      (await GET(new Request("https://example.test"), context)).status,
    ).toBe(409);
  });
});
