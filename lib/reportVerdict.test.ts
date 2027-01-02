import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { recordedScores } from "./reportScores";
import { reportVerdict } from "./reportVerdict";
import DecisionTree from "@/app/dossier/DecisionTree";

const scan = {
  id: "scan", extension_id: "org.app", version: "1", artifact_sha256: "a".repeat(64),
  analysis_status: "complete", decision: "allow", coverage_percent: 100,
  analysis_coverage: { required_providers_complete: true }, decision_reason: "Contradictory upstream prose",
};
const evaluate = (changes = {}, files = 2) =>
  reportVerdict({ ...scan, ...changes }, "org.app", "1", "vs-marketplace", files);

it.each(["allow", "review", "block", "incomplete"])("explains %s without trusting upstream copy", decision => {
  const result = evaluate({ decision });
  expect(result.decision).toBe(decision);
  expect(result.reason.toLowerCase()).toContain(decision);
  expect(result.reason).not.toContain("upstream");
  expect(result.reason.match(/[.!?]/g)).toHaveLength(1);
});

it.each([undefined, 0, 1, 99, 101, NaN])("withholds allow for %s coverage", coverage_percent => {
  expect(evaluate({ coverage_percent }).decision).toBe("incomplete");
});
it.each([
  { artifact_identity: { signature: { package_integrity: { matched: false } } } },
  { artifact_identity: { registry_integrity_mismatch: true } },
  { artifact_identity: { signature: { package_integrity: { metadata_mismatch: true } } } },
  { registry_integrity_mismatch: true },
  { artifact_inventory: { vsix_signature: { package_integrity: { metadata_mismatch: true } } } },
  { analysis_coverage: { discovered_files: 0 } },
  { analysis_coverage: { required_providers: ["ast"], completed_required_providers: [] } },
  { analysis_coverage: { providers: { ast: { status: "failed" } } } },
  { analysis_coverage: { executable_file_coverage_percent: 100 }, coverage_percent: 1 },
  { id: "" }, { extension_id: "" }, { version: "2" }, { artifact_sha256: "" },
  { artifact_sha256: "x".repeat(64) }, { artifact_identity: { sha256: "b".repeat(64) } },
  { artifact_identity: { original_registry_artifact: false } },
  { analysis_status: "failed" }, { analysis_status: "incomplete" },
  { analysis_coverage: { required_providers_complete: false } },
  { analysis_coverage: { status: "failed" } },
  { provider_coverage: { parser: { status: "failed" } } },
  { analysis_coverage: { executable_file_coverage_percent: 99 } },
  { analysis_coverage: { analyzed_executable_files: [] } },
  { artifact_inventory: { file_count: 0 } },
])("rejects contradictory or missing evidence %j", changes => {
  expect(evaluate(changes).decision).toBe("incomplete");
});
it("rejects empty dossiers and unknown registry", () => {
  expect(evaluate({}, 0).decision).toBe("incomplete");
  expect(reportVerdict(scan, "org.app", "1", "").decision).toBe("incomplete");
});
it("keeps block and review warnings visible through failed analysis", () => {
  expect(evaluate({ decision: "block", analysis_status: "failed" })).toMatchObject({ decision: "block", complete: false });
  expect(evaluate({ decision: "review", coverage_percent: 1 }).reason).toMatch(/incomplete.*review/i);
});
it("renders five ordered facts without inferring chains from a score", () => {
  const verdict = evaluate({ score_details: { counts: { correlated: 2 } } });
  const html = renderToStaticMarkup(createElement(DecisionTree, { verdict, groups: 3 }));
  expect(html).toMatch(/Artifact.*Completion.*Coverage.*Evidence.*3 actionable groups.*Decision/);
  expect(html).not.toMatch(/chain|correlat|upstream/i);
});

it("requires positive analyzer evidence even at 100% coverage", () => {
  expect(evaluate({ analysis_coverage: {} })).toMatchObject({ decision: "incomplete", analyzerStatus: "Unconfirmed" });
  expect(evaluate({ analysis_coverage: { required_providers: ["ast"], completed_required_providers: ["ast"] } }).decision).toBe("allow");
  expect(evaluate({ analysis_coverage: { required_providers_complete: true, required_providers: ["ast"], completed_required_providers: [] } }).decision).toBe("incomplete");
  expect(evaluate({ analysis_coverage: {}, decision: "block" })).toMatchObject({ decision: "block", complete: false });
});

it("preserves missing and measured scores independently", () => {
  expect(recordedScores({ risk_score: 0 })).toEqual({ risk_score: 0, malware_score: null });
  expect(recordedScores({ risk_score: -1, malware_score: 100 })).toEqual({ risk_score: null, malware_score: 100 });
});
