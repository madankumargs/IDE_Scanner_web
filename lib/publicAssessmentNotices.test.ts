import { beforeEach, describe, expect, it, vi } from "vitest";
import { attachPublicAssessments } from "./publicAssessmentNotices";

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
});
