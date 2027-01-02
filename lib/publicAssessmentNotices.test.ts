import { describe, expect, it, vi } from "vitest";
import { attachPublicAssessments, attachPublicProductNotice, attachVisiblePublicAssessments } from "./publicAssessmentNotices";

const mocks = vi.hoisted(() => ({ privateDb: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("./cloudflarePrivate", () => ({ privateDb: mocks.privateDb }));
const corrected = { scan_id: "02dbeb9d-d7a9-4dac-b9fa-52358078e54b", extension_id: "redhat.fabric8-analytics", version: "1.1.0", artifact_sha256: "ea3c3cb87b89be1e0cebf198a743be5b89882b7f2c2bb1269ec1423815e57a41" };
const other = { ...corrected, scan_id: "other-scan", extension_id: "publisher.extension" };

describe("public notice budget", () => {
  it("shows the static correction and fails closed for unknown notices without private reads", async () => {
    const [fixed, unknown] = await attachPublicAssessments([corrected, other]);
    expect(fixed).toMatchObject({ assessment_current: false, report_notice_availability: "available", report_notice: { state: "corrected" } });
    expect(unknown).toMatchObject({ assessment_current: false, report_notice_availability: "unavailable", report_notice: null });
    expect(mocks.privateDb).not.toHaveBeenCalled();
  });
  it("does not hydrate private notices even for a 10,000-report publication", async () => {
    const rows = Array.from({ length: 10000 }, (_, index) => ({ ...other, scan_id: `scan-${index}` }));
    const page = await attachVisiblePublicAssessments(rows, 4800, 24);
    expect(page).toHaveLength(24);
    expect(page[0].scan_id).toBe("scan-4800");
    expect(page.every(item => !item.assessment_current && item.report_notice_availability === "unavailable")).toBe(true);
    expect(mocks.privateDb).not.toHaveBeenCalled();
  });
  it("projects exact product notices without consulting private storage", async () => {
    const product = await attachPublicProductNotice({ scan: { ...corrected, id: corrected.scan_id } });
    expect(product?.scan).toMatchObject({ assessment_current: false, report_notice: { state: "corrected" } });
    expect(mocks.privateDb).not.toHaveBeenCalled();
  });
});
