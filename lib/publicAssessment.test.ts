import { describe, expect, it } from "vitest";
import { projectPublicAssessment, currentAssessmentTotals, assessmentPresentation } from "./publicAssessment";

const corrected = { scan_id: "02dbeb9d-d7a9-4dac-b9fa-52358078e54b", extension_id: "redhat.fabric8-analytics", version: "1.1.0", artifact_sha256: "ea3c3cb87b89be1e0cebf198a743be5b89882b7f2c2bb1269ec1423815e57a41", decision: "block", public_outcome: "confirmed_threat", decision_reason: "Confirmed malicious" };

describe("public assessment projection", () => {
  it("retains historical evidence while withdrawing the current claim", () => {
    const item = projectPublicAssessment(corrected);
    expect(item.decision).toBe("block");
    expect(item.assessment_current).toBe(false);
    expect(item.report_notice?.state).toBe("corrected");
    expect(assessmentPresentation(item)).toMatchObject({ decision: "incomplete", label: "Classification corrected", reason: expect.stringContaining("withdrew") });
    expect(currentAssessmentTotals([item])).toMatchObject({ releases: 1, complete: 0, blocked: 0, review: 0 });
  });
  it.each([{ version: "1.1.1" }, { extension_id: "other.name" }, { artifact_sha256: "b".repeat(64) }])("rejects mismatched identity %j", change => {
    const item = projectPublicAssessment({ ...corrected, ...change });
    expect(item.report_notice).toBeNull();
    expect(item.report_notice_availability).toBe("unavailable");
    expect(item.assessment_current).toBe(false);
  });
  it("does not count unavailable assessments as current", () => {
    const item = projectPublicAssessment({ ...corrected, scan_id: "other" }, null, false);
    expect(currentAssessmentTotals([item]).blocked).toBe(0);
    expect(assessmentPresentation(item)).toMatchObject({ decision: "incomplete", label: "Notice status unavailable" });
  });
});
