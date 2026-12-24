import { describe, expect, it } from "vitest";
import { chooseBaselineVersion, chooseEvidenceBaseline, reportedEvidence } from "./versionSelection";

const versions = (...values: string[]) => values.map((version) => ({ version }));

describe("comparison baseline selection", () => {
  it("chooses the closest older release even for a historical target and unsorted input", () => {
    expect(chooseBaselineVersion(versions("1.5.8", "1.5.6", "1.5.7", "1.4.9"), "", "1.5.7")).toBe("1.5.6");
    expect(chooseBaselineVersion(versions("3.0.0", "2.0.0", "1.0.0"), "", "3.0.0")).toBe("2.0.0");
  });
  it("leaves the baseline empty when no earlier release or reliable ordering is available", () => {
    expect(chooseBaselineVersion(versions("1.5.8", "1.5.7"), "", "1.5.7")).toBe("");
    expect(chooseBaselineVersion(versions("latest", "1.5.7", "1.5.6"), "", "1.5.7")).toBe("");
    expect(chooseBaselineVersion(versions("1.5.8", "1.5.6"), "", "1.5.7")).toBe("");
  });
  it("respects an explicitly selected distinct baseline", () => {
    expect(chooseBaselineVersion(versions("1.5.8", "1.5.7", "1.5.6"), "1.5.8", "1.5.7")).toBe("1.5.8");
  });
  it("does not silently substitute a missing or identical explicit baseline", () => {
    const listed = versions("3.0.0", "2.0.0", "1.0.0");
    expect(chooseBaselineVersion(listed, "1.5.0", "3.0.0")).toBe("");
    expect(chooseBaselineVersion(listed, "3.0.0", "3.0.0")).toBe("");
  });
  it("orders prereleases and large numeric segments using SemVer rules", () => {
    expect(chooseBaselineVersion(versions("1.0.0", "1.0.0-rc.10", "1.0.0-rc.2"), "", "1.0.0")).toBe("1.0.0-rc.10");
    expect(chooseBaselineVersion(versions("90071992547409930.0.0", "90071992547409929.0.0"), "", "90071992547409930.0.0")).toBe("90071992547409929.0.0");
    expect(chooseBaselineVersion(versions("1.0.0-rc.01", "1.0.0"), "", "1.0.0")).toBe("");
  });
});

const listedScan = "ae42c39a-e2f1-4610-be88-fc70ca018f33";
describe("comparison evidence selection", () => {
  it("does not auto-select a marketplace release without a listed completed scan", () => {
    const rows = [
      { version: "2.0.0", scan_state: "complete", latest_scan_id: listedScan },
      { version: "1.9.0", scan_state: "not_scanned" },
      { version: "1.8.0", scan_state: "incomplete" },
    ];
    expect(chooseEvidenceBaseline(rows, "", "2.0.0")).toBe("");
    expect(chooseEvidenceBaseline(rows, "1.9.0", "2.0.0")).toBe("1.9.0");
    expect(chooseEvidenceBaseline(rows, "1.7.0", "2.0.0")).toBe("");
    expect(chooseEvidenceBaseline(rows, "2.0.0", "2.0.0")).toBe("");
  });

  it("chooses the nearest earlier release with a complete scan ID, not the nearest registry listing", () => {
    const rows = [
      { version: "2.0.0", scan_state: "complete", latest_scan_id: listedScan },
      { version: "1.9.0", scan_state: "not_scanned" },
      { version: "1.8.0", scan_state: "complete", latest_scan_id: listedScan },
      { version: "1.7.0", scan_state: "complete" },
    ];
    expect(chooseEvidenceBaseline(rows, "", "2.0.0")).toBe("1.8.0");
  });

  it("distinguishes unknown metadata and missing scan states", () => {
    expect(reportedEvidence({ scan_state: "complete" })).toEqual({ kind: "unknown", label: "Completed scan ID not reported" });
    expect(reportedEvidence({})).toEqual({ kind: "unknown", label: "Scan status not reported" });
    expect(reportedEvidence({ scan_state: "not_scanned" })).toEqual({ kind: "unavailable", label: "No scan listed" });
    expect(reportedEvidence({ scan_state: "complete", latest_scan_id: listedScan })).toMatchObject({ kind: "complete", scanId: listedScan });
  });

  it("keeps provided scan identity instead of substituting metadata's latest scan", () => {
    const otherScan = "1f487965-936e-458a-ba26-0b5e74366646";
    expect(reportedEvidence({ scan_state: "complete", latest_scan_id: listedScan }, otherScan)).toMatchObject({ kind: "pinned", scanId: otherScan });
    expect(reportedEvidence({ scan_state: "not_scanned" }, otherScan)).toMatchObject({ kind: "pinned", scanId: otherScan });
    expect(reportedEvidence({ scan_state: "complete", latest_scan_id: listedScan }, "wrong-id")).toEqual({ kind: "pinned", label: "Requested scan · verification required" });
  });
});
