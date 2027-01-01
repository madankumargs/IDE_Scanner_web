import { beforeEach, describe, expect, it, vi } from "vitest";
import { attachPublicAssessments, attachVisiblePublicAssessments } from "./publicAssessmentNotices";

const mocks = vi.hoisted(() => ({ privateDb: vi.fn(), all: vi.fn(), bind: vi.fn(), prepare: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("./cloudflarePrivate", () => ({ privateDb: mocks.privateDb }));

const corrected = { scan_id: "02dbeb9d-d7a9-4dac-b9fa-52358078e54b", extension_id: "redhat.fabric8-analytics", version: "1.1.0", artifact_sha256: "ea3c3cb87b89be1e0cebf198a743be5b89882b7f2c2bb1269ec1423815e57a41" };
const other = { ...corrected, scan_id: "other-scan", extension_id: "publisher.extension" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.privateDb.mockReturnValue({ prepare: mocks.prepare });
  mocks.prepare.mockReturnValue({ bind: mocks.bind });
  mocks.bind.mockReturnValue({ all: mocks.all });
  mocks.all.mockResolvedValue({ success: true, results: [] });
});

describe("public notice reads", () => {
  it("retains the static correction when the notice backend fails", async () => {
    mocks.all.mockRejectedValue(Error("unavailable"));
    const [fixed, unknown] = await attachPublicAssessments([corrected, other]);
    expect(fixed).toMatchObject({ assessment_current: false, report_notice_availability: "available", report_notice: { state: "corrected" } });
    expect(unknown).toMatchObject({ assessment_current: false, report_notice_availability: "unavailable" });
  });
  it("batches reads and checks notice identity", async () => {
    mocks.all.mockResolvedValue({ success: true, results: [{ ...other, version: "wrong", state: "resolved" }] });
    const [item] = await attachPublicAssessments([other, other]);
    expect(item).toMatchObject({ assessment_current: false, report_notice_availability: "unavailable", report_notice: null });
    expect(mocks.bind).toHaveBeenCalledTimes(1);
    expect(mocks.bind).toHaveBeenCalledWith(JSON.stringify([other.scan_id]));
  });
  it("bounds SQL batches", async () => {
    await attachPublicAssessments(Array.from({ length: 1001 }, (_, index) => ({ ...other, scan_id: `scan-${index}` })));
    expect(mocks.bind).toHaveBeenCalledTimes(2);
  });
  it("hydrates only the visible page of a 10,000-report publication", async () => {
    const publication = Array.from({ length: 10000 }, (_, index) => ({ ...other, scan_id: `scan-${index}` }));
    const page = await attachVisiblePublicAssessments(publication, 4800, 24);
    expect(page).toHaveLength(24);
    expect(page[0].scan_id).toBe("scan-4800");
    expect(mocks.prepare).toHaveBeenCalledTimes(1);
    expect(mocks.bind).toHaveBeenCalledTimes(1);
    const payload = String(mocks.bind.mock.calls[0][0]);
    expect(JSON.parse(payload)).toHaveLength(24);
    expect(new TextEncoder().encode(payload).length).toBeLessThan(1024);
    expect(String(mocks.prepare.mock.calls[0][0])).toContain("length(CAST(public_note AS BLOB))<=10000");
  });
  it("rechecks a changed correction on the next read", async () => {
    const notice = { ...other, state: "corrected", public_note: "Classification withdrawn", revision: 1, updated_at: "2026-01-01" };
    const [before] = await attachVisiblePublicAssessments([other], 0, 1);
    mocks.all.mockResolvedValue({ success: true, results: [notice] });
    const [after] = await attachVisiblePublicAssessments([other], 0, 1);
    expect(before.assessment_current).toBe(true);
    expect(after).toMatchObject({ assessment_current: false, report_notice: { state: "corrected" } });
    expect(mocks.all).toHaveBeenCalledTimes(2);
  });
});
