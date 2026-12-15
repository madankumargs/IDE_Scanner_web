import { expect, it } from "vitest";
import { reportSummary } from "./reportSummary";

it("preserves specific findings and never invents an outcome for missing data", () => {
  const reason = "Review required for a new permission.";
  expect(reportSummary(reason)).toBe(reason);
  expect(reportSummary(null)).toBe("");
  expect(reportSummary("Open the exact artifact evidence.")).toBe("Open the report to see what was checked.");
  expect(reportSummary("Correlated static evidence matches a realistic abuse path and needs manual verification.")).toContain("Check what this version can access");
});
