import { beforeEach, describe, expect, it, vi } from "vitest";

const { summary } = vi.hoisted(() => ({ summary: vi.fn() }));
vi.mock("@/lib/productData", () => ({ getPublicVersionSummary: summary }));
import { GET } from "./route";

const digest = "a".repeat(64);
const record = {
  extension: { id: "pub.one", registry: "vs-marketplace" },
  version: { version: "1.0.0" },
  scan: { id: "scan-1", extension_id: "pub.one", version: "1.0.0", artifact_sha256: digest,
    artifact_identity: { registry: "vs-marketplace" }, analysis_status: "complete" },
};
const query = (overrides: Record<string, string> = {}) => new Request("https://example.test/api/public/extension-compare?" +
  new URLSearchParams({ id: "pub.one", version: "1.0.0", scanId: "scan-1", sha256: digest, registry: "vs-marketplace", ...overrides }));

beforeEach(() => { summary.mockReset(); summary.mockResolvedValue(record); });
describe("public extension comparison", () => {
  it("serves only the exact published tuple", async () => {
    expect((await GET(query())).status).toBe(200);
    const changes: Record<string, string>[] = [{ scanId: "other" }, { sha256: "b".repeat(64) }, { registry: "openvsx" }, { version: "2.0.0" }, { id: "pub.two" }];
    for (const change of changes)
      expect((await GET(query(change))).status).toBe(404);
  });
  it("rejects incomplete pins and reports provider failure", async () => {
    expect((await GET(query({ version: "" }))).status).toBe(400);
    summary.mockRejectedValueOnce(new Error("unavailable"));
    expect((await GET(query())).status).toBe(503);
  });
});
