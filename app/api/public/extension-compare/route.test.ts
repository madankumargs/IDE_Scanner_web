import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ limit: vi.fn(), begin: vi.fn(), rows: vi.fn(), current: vi.fn(), notices: vi.fn() }));
vi.mock("@/lib/publicExtensionRateLimit", () => ({ checkPublicExtensionRateLimit: mocks.limit }));
vi.mock("@/lib/cloudflareRegistry", () => ({ beginCloudflareGateRead: mocks.begin, getCloudflareGateHistoryMetadata: mocks.rows, cloudflareGateGenerationStillCurrent: mocks.current }));
vi.mock("@/lib/publicationHealth", () => ({ hasAccuracyGateAttestation: () => true }));
vi.mock("@/lib/publicAssessmentNotices", () => ({ attachPublicAssessments: mocks.notices }));
import { GET } from "./route";
import { handlePublicExtensionCompare } from "@/lib/publicExtensionCompareHandler";
const digest = "a".repeat(64);
const row = { extension_id: "pub.one", version: "1.0.0", scan_id: "scan-1", artifact_sha256: digest,
  artifact_identity: { registry: "vs-marketplace", target_platform: "linux-x64" } };
const query = (overrides: Record<string, string> = {}) => new Request("https://example.test/api/public/extension-compare?" +
  new URLSearchParams({ id: "pub.one", version: "1.0.0", scanId: "scan-1", sha256: digest, registry: "vs-marketplace", platform: "linux-x64", ...overrides }));
beforeEach(() => {
  vi.resetAllMocks();
  mocks.limit.mockResolvedValue("allowed"); mocks.begin.mockResolvedValue({ generation: "g" });
  mocks.rows.mockResolvedValue([row]); mocks.current.mockResolvedValue(true);
  mocks.notices.mockResolvedValue([{ report_notice: null }]);
});
describe("public comparison route", () => {
  it("matches exact membership through replacement, provider and platform conflicts", async () => {
    expect((await handlePublicExtensionCompare(query())).status).toBe(200);
    for (const change of [{ scanId: "other" }, { sha256: "b".repeat(64) }, { registry: "openvsx" }, { platform: "win32-x64" }, { version: "2.0.0" }] as Record<string, string>[])
      expect((await handlePublicExtensionCompare(query(change))).status).toBe(404);
    mocks.rows.mockResolvedValue([{ ...row, scan_id: "replacement" }]);
    expect((await handlePublicExtensionCompare(query())).status).toBe(404);
  });
  it("limits invalid requests and rejects incomplete pins before publication work", async () => {
    mocks.limit.mockResolvedValueOnce("limited");
    expect((await handlePublicExtensionCompare(query({ platform: "" }))).status).toBe(429);
    expect((await handlePublicExtensionCompare(query({ platform: "" }))).status).toBe(400);
    expect(mocks.begin).not.toHaveBeenCalled();
    mocks.limit.mockResolvedValue("unavailable");
    expect((await handlePublicExtensionCompare(query())).status).toBe(503);
    expect(mocks.begin).not.toHaveBeenCalled();
  });
  it("rejects contradictory or incomplete published identities and duplicate exact rows", async () => {
    for (const candidate of [
      { ...row, registry: "openvsx" },
      { ...row, artifact_identity: { ...row.artifact_identity, target_platform: "" } },
      { ...row, artifact_identity: { ...row.artifact_identity, verified: false } },
      { ...row, artifact_identity: { ...row.artifact_identity, original_registry_artifact: false } },
      { ...row, artifact_identity: { ...row.artifact_identity, signature: { package_integrity: { matched: false } } } },
    ]) {
      mocks.rows.mockResolvedValue([candidate]);
      expect((await handlePublicExtensionCompare(query())).status).toBe(404);
    }
    mocks.rows.mockResolvedValue([row, row]);
    expect((await handlePublicExtensionCompare(query())).status).toBe(404);
    expect(mocks.notices).not.toHaveBeenCalled();
  });
  it("fails closed on generation rotation and preserves historical notices", async () => {
    mocks.notices.mockResolvedValue([{ report_notice: { state: "withdrawn", public_note: "Withdrawn" } }]);
    const body = await (await handlePublicExtensionCompare(query())).json();
    expect(body.items[0].column.assessmentCurrent).toBe(false);
    expect(body.items[0].column.notice.state).toBe("withdrawn");
    mocks.current.mockResolvedValue(false);
    expect((await handlePublicExtensionCompare(query())).status).toBe(503);
  });
});

it("keeps the public route disabled even with a permissive limiter", async () => {
  expect((await GET()).status).toBe(503);
  expect(mocks.limit).not.toHaveBeenCalled();
  expect(mocks.begin).not.toHaveBeenCalled();
});
